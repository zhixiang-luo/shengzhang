import { formatCents } from '@shengzhang/domain';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { CategoryIcon } from '../components/CategoryIcon';
import { DateTimePickerSheet } from '../components/DateTimePickerSheet';
import { Icon } from '../components/Icon';
import { LedgerPageFooter } from '../components/LedgerPageFooter';
import { listCategories, type CategoryRow } from '../db/categoryRepository';
import type { AppDatabase } from '../db/DatabaseProvider';
import { readLegacyLedgerDates, searchTransactionPage, type LedgerPageRequest } from '../db/ledgerReadRepository';
import type { TransactionRow } from '../db/transactionRepository';
import { describeLedgerEntry } from '../features/ledger/useLedgerMonth';
import { useLedgerRead } from '../features/ledger/useLedgerRead';
import {
  countActiveSearchFilters,
  dateFromLocalDateKey,
  datePresets,
  normalizeLedgerSearchFilters,
  presetDates,
  togglePreset,
  updateSearchDate,
  type LedgerSearchDateField,
  type LedgerSearchDraft,
} from '../features/search/ledgerSearch';
import { askLedger } from '../features/search/askLedger';
import { trackAnalyticsEvent } from '../services/analytics';
import { colors, radii, spacing, typography } from '../theme/tokens';
import { formatDayHeading, formatTime, localDateKey } from '../utils/date';

type SearchInfo = {
  categories: CategoryRow[];
  byId: ReadonlyMap<string, CategoryRow>;
  total: number;
  sums: { expenseMinor: number; incomeMinor: number } | null;
  legacyDates?: Awaited<ReturnType<typeof readLegacyLedgerDates>>;
};

const NO_CATEGORIES: CategoryRow[] = [];
const NO_CATEGORY_MAP: ReadonlyMap<string, CategoryRow> = new Map();
const SEARCH_INPUT_DELAY = 140;
const searchResultKey = (entry: TransactionRow) => entry.id;
const resultSeparator = () => <View style={styles.resultDivider} />;

const EMPTY_DRAFT: LedgerSearchDraft = {
  query: '',
  type: 'all',
  categoryId: null,
  startDate: null,
  endDate: null,
  minAmount: '',
  maxAmount: '',
};

export default function SearchScreen() {
  const params = useLocalSearchParams<{ categoryId?: string; onlyUnsubdivided?: string; query?: string; startDate?: string; endDate?: string }>();
  const [draft, setDraft] = useState<LedgerSearchDraft>(() => {
    const categoryId = typeof params.categoryId === 'string' && params.categoryId ? params.categoryId : null;
    return {
      ...EMPTY_DRAFT,
      type: categoryId ? 'expense' : 'all',
      categoryId,
      onlyUnsubdivided: Boolean(categoryId && params.onlyUnsubdivided === '1'),
      query: typeof params.query === 'string' ? params.query : '',
      startDate: typeof params.startDate === 'string' ? params.startDate : null,
      endDate: typeof params.endDate === 'string' ? params.endDate : null,
    };
  });
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const today = new Date();
  const [datePickerField, setDatePickerField] = useState<LedgerSearchDateField | null>(
    null,
  );
  useFocusEffect(
    useCallback(() => {
      trackAnalyticsEvent('ledger_search_opened');
    }, []),
  );
  const normalized = useMemo(() => {
    try {
      return {
        filters: normalizeLedgerSearchFilters(draft),
        error: null as string | null,
      };
    } catch (caught) {
      return {
        filters: null,
        error: caught instanceof Error ? caught.message : '筛选条件不正确',
      };
    }
  }, [draft]);

  const filters = normalized.filters;
  const query = filters?.query ?? '';
  const [settledQuery, setSettledQuery] = useState(query);
  useEffect(() => {
    if (query === settledQuery) return;
    const timer = setTimeout(() => setSettledQuery(query), SEARCH_INPUT_DELAY);
    return () => clearTimeout(timer);
  }, [query, settledQuery]);

  const waitingForInput = Boolean(filters && query !== settledQuery);
  const key = filters && !waitingForInput ? JSON.stringify(filters) : null;
  const read = useCallback(async (db: AppDatabase, request: LedgerPageRequest, previous?: SearchInfo) => {
    if (!filters) throw new Error('筛选条件不正确');
    if (request.cursor && previous) {
      const page = await searchTransactionPage(db.$client, filters, previous.byId, request, previous.legacyDates);
      return { ...page, info: previous };
    }
    const categories = listCategories(db, true);
    const byId = new Map(categories.map((category) => [category.id, category]));
    const legacyDates = await readLegacyLedgerDates(db.$client);
    const page = await searchTransactionPage(db.$client, filters, byId, request, legacyDates);
    return { ...page, info: { categories, byId, legacyDates, sums: page.sums, total: page.total ?? 0 } };
  }, [filters]);
  const { snapshot, lastInfo, loading, error: loadError, loadingMore, pageError, loadMore, refresh } = useLedgerRead(key, read);
  const total = snapshot?.info.total;
  const sums = snapshot?.info.sums;
  const recent = Boolean(draft.recent);
  const categories = lastInfo?.categories ?? NO_CATEGORIES;
  const categoryMap = lastInfo?.byId ?? NO_CATEGORY_MAP;
  const renderResult = useCallback(({ item }: { item: TransactionRow }) => (
    <SearchResultRow transaction={item} categories={categoryMap} recent={recent} />
  ), [categoryMap, recent]);

  const activeFilterCount = filters ? countActiveSearchFilters(filters) : 0;

  const categorySections = useMemo(() => {
    const types: ('expense' | 'income')[] =
      draft.type === 'income' ? ['income'] : draft.type === 'expense' ? ['expense'] : ['expense', 'income'];
    return types.map((type) => {
      const roots = categories
        .filter(
          (category) =>
            category.type === type &&
            category.parentId === null &&
            (showArchived || !category.isArchived || category.id === draft.categoryId || category.id === categoryMap.get(draft.categoryId ?? '')?.parentId),
        )
        .sort((left, right) => left.sortOrder - right.sortOrder);
      return {
        type,
        title: type === 'expense' ? '支出分类' : '收入分类',
        categories: roots.flatMap((root) => [
          root,
          ...categories
            .filter((category) => category.parentId === root.id && (showArchived || !category.isArchived || category.id === draft.categoryId))
            .sort((left, right) => left.sortOrder - right.sortOrder),
        ]),
      };
    });
  }, [categories, categoryMap, draft.type, draft.categoryId, showArchived]);

  const setType = (type: 'all' | 'expense' | 'income') => {
    setDraft((current) => {
      const selectedCategory = current.categoryId
        ? categoryMap.get(current.categoryId)
        : null;
      const keepCategory = type === 'all' || selectedCategory?.type === type;
      return {
        ...current,
        type,
        categoryId: keepCategory ? current.categoryId : null,
        onlyUnsubdivided: keepCategory && Boolean(current.onlyUnsubdivided),
      };
    });
  };

  const clearFilters = () => {
    setDraft(EMPTY_DRAFT);
    setShowArchived(false);
    setSettledQuery('');
    setFiltersOpen(false);
  };

  const clearDate = (field: LedgerSearchDateField) => {
    setDraft((current) => ({ ...current, [field]: null }));
  };

  const openDatePicker = (field: LedgerSearchDateField) => {
    Keyboard.dismiss();
    setDatePickerField(field);
  };

  const selectedDateKey =
    datePickerField === 'startDate'
      ? draft.startDate
      : datePickerField === 'endDate'
        ? draft.endDate
        : null;
  const datePickerValue = useMemo(
    () => dateFromLocalDateKey(selectedDateKey),
    [selectedDateKey],
  );

  const ask = (text: string) => {
    const parsed = askLedger(text, categories);
    if (!parsed) return false;
    Keyboard.dismiss();
    setDraft({ ...EMPTY_DRAFT, ...parsed, recent });
    setSettledQuery(parsed.query ?? '');
    setFiltersOpen(false);
    trackAnalyticsEvent('ledger_search_applied', { filterCount: countActiveSearchFilters(normalizeLedgerSearchFilters(parsed)) });
    return true;
  };

  const trackApplied = () => {
    if (ask(draft.query ?? '')) return;
    if (!filters) return;
    setSettledQuery(filters.query);
    trackAnalyticsEvent('ledger_search_applied', {
      filterCount: countActiveSearchFilters(filters),
    });
  };

  const filterButtonLabel =
    activeFilterCount > 0 ? `筛选 ${activeFilterCount}` : '筛选';
  const selectedCategoryName = draft.categoryId ? categoryMap.get(draft.categoryId)?.name : null;
  const resultTitle = activeFilterCount > 0 ? '搜索结果' : recent ? '最近记入' : '最近账单';
  const dateRangeLabel = draft.startDate === draft.endDate
    ? draft.startDate
    : draft.startDate && draft.endDate ? `${draft.startDate} 至 ${draft.endDate}` : draft.startDate ? `从 ${draft.startDate} 起` : draft.endDate ? `截至 ${draft.endDate}` : null;
  const resultHint = normalized.error ? '条件有误，暂不显示结果'
    : total !== undefined ? `${dateRangeLabel ? `${dateRangeLabel} · ` : ''}${total} 笔账单`
    : loadError ? '请重新读取' : '正在查找账单';

  const listHeader = (
    <View>
      <View style={styles.intro}>
        <Text style={styles.eyebrow}>FIND THAT ENTRY</Text>
        <Text style={styles.title}>找回每一笔</Text>
        <Text style={styles.subtitle}>输入「上月打车花了多少」后点搜索，本机查账。</Text>
      </View>

      <View style={[styles.searchBox, normalized.error && styles.searchBoxError]}>
        <Icon name="search" size={20} color={colors.inkTertiary} />
        <TextInput
          accessibilityLabel="搜索账单"
          autoCapitalize="none"
          autoCorrect={false}
          clearButtonMode="never"
          onChangeText={(query) => setDraft((current) => ({ ...current, query }))}
          onSubmitEditing={trackApplied}
          maxLength={80}
          placeholder="搜备注、分类，或问一句"
          placeholderTextColor={colors.inkTertiary}
          returnKeyType="search"
          style={styles.searchInput}
          value={draft.query ?? ''}
        />
        {draft.query ? (
          <Pressable
            accessibilityLabel="清除搜索词"
            onPress={() => setDraft((current) => ({ ...current, query: '' }))}
            style={styles.clearQuery}
          >
            <Icon name="close" size={16} color={colors.inkTertiary} />
          </Pressable>
        ) : null}
      </View>

      {!filtersOpen && !query && !activeFilterCount ? (
        <View style={styles.suggestions}>
          {['上月打车', '本月咖啡', '近7天餐饮'].map(text => (
            <Pressable accessibilityRole="button" key={text} disabled={!categories.length}
              onPress={() => ask(text)} style={styles.suggestion}>
              <Text style={styles.suggestionText}>{text}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <View style={styles.quickFilters}>
        <View style={styles.typeSegment}>
          {(
            [
              ['all', '全部'],
              ['expense', '支出'],
              ['income', '收入'],
            ] as const
          ).map(([value, label]) => (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: draft.type === value }}
              key={value}
              onPress={() => setType(value)}
              style={[
                styles.typeOption,
                draft.type === value && styles.typeOptionActive,
              ]}
            >
              <Text
                style={[
                  styles.typeText,
                  draft.type === value && styles.typeTextActive,
                ]}
              >
                {label}
              </Text>
            </Pressable>
          ))}
        </View>
        <Pressable
          accessibilityLabel={filterButtonLabel}
          accessibilityState={{ expanded: filtersOpen }}
          onPress={() => setFiltersOpen((open) => !open)}
          style={[styles.filterButton, filtersOpen && styles.filterButtonOpen]}
        >
          <Icon
            name="settings"
            size={16}
            color={filtersOpen ? colors.surface : colors.inkSecondary}
          />
          <Text
            style={[
              styles.filterButtonText,
              filtersOpen && styles.filterButtonTextOpen,
            ]}
          >
            {filterButtonLabel}
          </Text>
        </Pressable>
      </View>

      <View style={styles.presets}>
        {datePresets.map(label => {
          const range = presetDates(label, today);
          const selected = draft.startDate === range.startDate && draft.endDate === range.endDate;
          return (
            <Pressable key={label} accessibilityRole="button" accessibilityState={{ selected }}
              accessibilityHint={selected ? '再次点击清除日期' : '按此范围查账'}
              onPress={() => setDraft(current => togglePreset(current, range))}
              style={[styles.preset, selected && styles.typeOptionActive]}>
              <Text style={[styles.typeText, selected && styles.typeTextActive]}>{label}</Text>
            </Pressable>
          );
        })}
      </View>
      {filtersOpen || normalized.error ? (
        <View style={styles.filterPanel}>
          <View style={styles.filterSection}>
            <Text style={styles.filterLabel}>日期范围</Text>
            <View style={styles.dateFields}>
              <DateRangeField
                label="开始日期"
                onClear={() => clearDate('startDate')}
                onPress={() => openDatePicker('startDate')}
                value={draft.startDate ?? null}
              />
              <DateRangeField
                label="结束日期"
                onClear={() => clearDate('endDate')}
                onPress={() => openDatePicker('endDate')}
                value={draft.endDate ?? null}
              />
            </View>
          </View>

          <View style={styles.filterSection}>
            <Text style={styles.filterLabel}>金额范围</Text>
            <View style={styles.rangeRow}>
              <FilterInput
                accessibilityLabel="最低金额"
                keyboardType="decimal-pad"
                onChangeText={(minAmount) =>
                  setDraft((current) => ({ ...current, minAmount }))
                }
                placeholder="最低 ¥"
                value={draft.minAmount ?? ''}
              />
              <Text style={styles.rangeDash}>—</Text>
              <FilterInput
                accessibilityLabel="最高金额"
                keyboardType="decimal-pad"
                onChangeText={(maxAmount) =>
                  setDraft((current) => ({ ...current, maxAmount }))
                }
                placeholder="最高 ¥"
                value={draft.maxAmount ?? ''}
              />
            </View>
          </View>

          {categories.some(category => category.isArchived) ? (
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: showArchived }}
              onPress={() => setShowArchived(current => !current)} style={styles.archiveToggle}>
              <Text style={styles.clearAllText}>{showArchived ? '收起已隐藏分类' : '显示已隐藏分类'}</Text>
            </Pressable>
          ) : null}
          {categorySections.map((section) => (
            <View key={section.type} style={styles.filterSection}>
              <Text style={styles.filterLabel}>{section.title}</Text>
              <View style={styles.categoryChips}>
                {section.categories.map((category) => {
                  const selected = draft.categoryId === category.id;
                  const isChild = category.parentId !== null;
                  return (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      key={category.id}
                      onPress={() =>
                        setDraft((current) => ({
                          ...current,
                          categoryId: selected ? null : category.id,
                          onlyUnsubdivided: false,
                        }))
                      }
                      style={[
                        styles.categoryChip,
                        isChild && styles.categoryChipChild,
                        selected && styles.categoryChipActive,
                      ]}
                    >
                      {isChild ? (
                        <Text
                          style={[
                            styles.childMark,
                            selected && styles.categoryChipTextActive,
                          ]}
                        >
                          ↳
                        </Text>
                      ) : null}
                      <Text
                        style={[
                          styles.categoryChipText,
                          selected && styles.categoryChipTextActive,
                        ]}
                      >
                        {category.name}{category.isArchived ? '（已隐藏）' : ''}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ))}

          {normalized.error ? (
            <Text style={styles.filterError}>{normalized.error}</Text>
          ) : null}

          <View style={styles.filterActions}>
            <Pressable onPress={clearFilters} style={styles.resetButton}>
              <Text style={styles.resetText}>全部清除</Text>
            </Pressable>
            <Pressable
              disabled={Boolean(normalized.error)}
              onPress={() => {
                trackApplied();
                setFiltersOpen(false);
              }}
              style={[
                styles.applyButton,
                normalized.error && styles.applyButtonDisabled,
              ]}
            >
              <Text style={styles.applyText}>
                {normalized.error ? '检查筛选条件' : total === undefined ? '查看结果' : `查看 ${total} 笔`}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {sums && total !== undefined && total > 0 ? (
        <View style={styles.totals}>
          <Text style={styles.totalHeading}>{activeFilterCount ? '全部匹配' : '全部账单'} · {total} 笔</Text>
          <View style={styles.totalLine}>
            {draft.type !== 'income' && <Text style={styles.sumText}>支出 ¥{formatCents(sums.expenseMinor)}</Text>}
            {draft.type !== 'expense' && <Text style={styles.sumText}>收入 ¥{formatCents(sums.incomeMinor)}</Text>}
          </View>
        </View>
      ) : null}
      <View style={styles.sortRow}>
        {(['按消费日', '最近记入'] as const).map((label, i) => (
          <Pressable key={label} accessibilityRole="button" accessibilityState={{ selected: recent === (i === 1) }}
            style={[styles.sort, recent === (i === 1) && styles.activeSort]}
            onPress={() => setDraft(current => ({ ...current, recent: i === 1 }))}>
            <Text style={styles.suggestionText}>{label}</Text>
          </Pressable>
        ))}
      </View>
      <View style={styles.resultHeading}>
        <View style={styles.resultCopy}>
          <Text style={styles.resultTitle}>
            {draft.onlyUnsubdivided ? `${selectedCategoryName ?? '历史分类'} · 未细分` : selectedCategoryName ? `${selectedCategoryName}明细` : resultTitle}
          </Text>
          <Text style={styles.resultHint}>{resultHint}</Text>
        </View>
        {activeFilterCount > 0 ? (
          <Pressable
            accessibilityLabel="清除全部筛选"
            onPress={clearFilters}
            style={styles.clearAllButton}
          >
            <Text style={styles.clearAllText}>清除筛选</Text>
          </Pressable>
        ) : null}
      </View>

      {loadError ? (
        <View style={styles.errorCard}>
          <Text style={styles.errorTitle}>账单没有读出来</Text>
          <Pressable onPress={refresh} style={styles.retryButton}>
            <Text style={styles.retryText}>重新读取</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <Pressable
          accessibilityLabel="返回上一页"
          onPress={() => router.back()}
          style={styles.headerButton}
        >
          <Icon name="back" size={20} color={colors.inkSecondary} />
        </Pressable>
        <Text style={styles.headerTitle}>搜索账单</Text>
        <View style={styles.headerSpace} />
      </View>

      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={8}
        style={styles.keyboardView}
      >
        <FlatList<TransactionRow>
          contentContainerStyle={styles.content}
          data={snapshot?.rows}
          initialNumToRender={12}
          maxToRenderPerBatch={12}
          windowSize={9}
          onEndReached={pageError ? undefined : loadMore}
          onEndReachedThreshold={1}
          ItemSeparatorComponent={resultSeparator}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          keyExtractor={searchResultKey}
          ListEmptyComponent={
            waitingForInput || loading ? (
              <ActivityIndicator accessibilityLabel="正在查找账单" color={colors.blushDeep} style={styles.empty} />
            ) : loadError || normalized.error ? undefined : (
              <View style={styles.empty}>
                <View style={styles.emptyIcon}>
                  <Icon name="search" size={25} color={colors.blushDeep} />
                </View>
                <Text style={styles.emptyTitle}>
                  {activeFilterCount > 0 ? '没有找到这组条件' : '账本还是空的'}
                </Text>
                <Text style={styles.emptyBody}>
                  {activeFilterCount > 0
                    ? '试着缩短关键词，或放宽分类、日期与金额范围。'
                    : '记下第一笔后，这里会按时间展示最近账单。'}
                </Text>
                {activeFilterCount > 0 ? (
                  <Pressable onPress={clearFilters} style={styles.emptyAction}>
                    <Text style={styles.emptyActionText}>清除全部筛选</Text>
                  </Pressable>
                ) : (
                  <Pressable
                    onPress={() => router.push('/entry')}
                    style={styles.emptyAction}
                  >
                    <Text style={styles.emptyActionText}>去记一笔</Text>
                  </Pressable>
                )}
              </View>
            )
          }
          ListHeaderComponent={listHeader}
          ListFooterComponent={<LedgerPageFooter loading={loadingMore} failed={Boolean(pageError)} onRetry={loadMore} />}
          renderItem={renderResult}
          showsVerticalScrollIndicator={false}
        />
      </KeyboardAvoidingView>

      <DateTimePickerSheet
        mode="date"
        onClose={() => setDatePickerField(null)}
        onConfirm={(date) => {
          if (!datePickerField) return;
          setDraft((current) => updateSearchDate(current, datePickerField, date));
          setDatePickerField(null);
        }}
        value={datePickerValue}
        visible={datePickerField !== null}
      />
    </SafeAreaView>
  );
}

const SearchResultRow = memo(function SearchResultRow({ transaction, categories, recent }: {
  recent: boolean;
  transaction: TransactionRow;
  categories: ReadonlyMap<string, CategoryRow>;
}) {
  const entry = describeLedgerEntry(transaction, categories);
  const name = entry.note || entry.subcategoryName || entry.categoryName;
  const income = entry.type === 'income';
  const amount = formatCents(entry.amountMinor);
  return (
    <Pressable
      accessibilityHint="打开账单编辑"
      accessibilityLabel={`${name}，${income ? '收入' : '支出'}${amount}元`}
      onPress={() => router.push({ pathname: '/entry', params: { id: entry.id } })}
      style={({ pressed }) => [styles.resultRow, pressed && styles.resultRowPressed]}
    >
      <View style={[styles.categoryIcon, { backgroundColor: `${entry.categoryColor}18` }]}>
        <CategoryIcon color={entry.categoryColor} icon={entry.categoryIcon} size={20} strokeWidth={1.7} />
      </View>
      <View style={styles.resultCopy}>
        <Text numberOfLines={1} style={styles.resultName}>{name}</Text>
        <Text numberOfLines={1} style={styles.resultMeta}>
          {entry.subcategoryName ? `${entry.categoryName} · ${entry.subcategoryName}` : entry.categoryName}
        </Text>
        <Text style={styles.resultDate}>
          {recent ? '发生 ' + localDateKey(new Date(entry.occurredAt)) : formatDayHeading(entry.occurredAt) + ' ' + formatTime(entry.occurredAt)}
        </Text>
        {recent ? <Text style={styles.resultDate}>{localDateKey(new Date(transaction.createdAt))} {formatTime(transaction.createdAt)} 记入</Text> : null}
      </View>
      <Text style={[styles.resultAmount, income && styles.incomeAmount]}>{income ? '+' : '−'}¥{amount}</Text>
      <Icon name="chevron-right" size={15} color={colors.inkTertiary} />
    </Pressable>
  );
});

function DateRangeField({
  label,
  onClear,
  onPress,
  value,
}: {
  label: string;
  onClear: () => void;
  onPress: () => void;
  value: string | null;
}) {
  return (
    <View style={styles.dateRangeField}>
      <Pressable
        accessibilityHint="打开月历选择日期"
        accessibilityLabel={`${label}，${value ?? '未选择'}`}
        accessibilityRole="button"
        onPress={onPress}
        style={styles.dateRangeTrigger}
      >
        <Icon name="calendar" size={15} color={colors.blushDeep} />
        <Text style={styles.dateRangeLabel}>{label}</Text>
        <Text
          numberOfLines={1}
          style={[styles.dateRangeText, !value && styles.dateRangePlaceholder]}
        >
          {value ?? '不限'}
        </Text>
      </Pressable>
      {value ? (
        <Pressable
          accessibilityLabel={`清除${label}`}
          accessibilityRole="button"
          onPress={onClear}
          style={styles.dateRangeClear}
        >
          <Icon name="close" size={14} color={colors.inkTertiary} />
        </Pressable>
      ) : null}
    </View>
  );
}

function FilterInput({
  accessibilityLabel,
  keyboardType = 'numbers-and-punctuation',
  onChangeText,
  placeholder,
  value,
}: {
  accessibilityLabel: string;
  keyboardType?: 'decimal-pad' | 'numbers-and-punctuation';
  onChangeText: (value: string) => void;
  placeholder: string;
  value: string;
}) {
  return (
    <TextInput
      accessibilityLabel={accessibilityLabel}
      autoCapitalize="none"
      autoCorrect={false}
      keyboardType={keyboardType}
      onChangeText={onChangeText}
      placeholder={placeholder}
      placeholderTextColor={colors.inkTertiary}
      style={styles.rangeInput}
      value={value}
    />
  );
}

const styles = StyleSheet.create({
  suggestions: { flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap', marginTop: spacing.sm },
  suggestion: { backgroundColor: colors.surfaceSunken, paddingHorizontal: spacing.sm, minHeight: 44, justifyContent: 'center', borderRadius: radii.pill },
  suggestionText: { color: colors.inkSecondary, fontWeight: '600', fontSize: 13 },
  totals: { padding: spacing.lg, gap: spacing.sm, marginVertical: spacing.md, backgroundColor: colors.ink, borderRadius: radii.md },
  totalHeading: { color: colors.surfaceSunken, fontSize: 13 },
  totalLine: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: spacing.sm },
  sumText: { fontVariant: ['tabular-nums'], fontSize: 19, fontWeight: '700', color: colors.surface },
  sortRow: { flexDirection: 'row', backgroundColor: colors.surfaceSunken, borderRadius: radii.pill, padding: 3, marginTop: spacing.md },
  sort: { flex: 1, minHeight: 44, justifyContent: 'center', alignItems: 'center', borderRadius: radii.pill },
  activeSort: { backgroundColor: colors.surface },
  safeArea: {
    flex: 1,
    backgroundColor: colors.canvas,
  },
  keyboardView: {
    flex: 1,
  },
  header: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
  },
  headerButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 15,
    backgroundColor: colors.surface,
  },
  headerTitle: {
    flex: 1,
    color: colors.ink,
    fontSize: 16,
    fontWeight: '700',
    textAlign: 'center',
  },
  headerSpace: {
    width: 44,
  },
  content: {
    flexGrow: 1,
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.huge,
  },
  intro: {
    paddingTop: spacing.sm,
    paddingBottom: spacing.lg,
  },
  eyebrow: {
    color: colors.blushDeep,
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 1.4,
  },
  title: {
    marginTop: 4,
    color: colors.ink,
    fontFamily: typography.display,
    fontSize: 31,
    fontWeight: '500',
    letterSpacing: -0.9,
  },
  subtitle: {
    marginTop: 6,
    color: colors.inkSecondary,
    fontSize: 12,
    lineHeight: 19,
  },
  searchBox: {
    height: 54,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingLeft: spacing.lg,
    paddingRight: 8,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 18,
    backgroundColor: colors.surface,
  },
  searchBoxError: {
    borderColor: '#E9C7C2',
  },
  searchInput: {
    flex: 1,
    height: 52,
    paddingTop: 0,
    paddingBottom: 0,
    paddingVertical: 0,
    color: colors.ink,
    fontSize: 15,
    lineHeight: 20,
    includeFontPadding: false,
    textAlignVertical: 'center',
  },
  clearQuery: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 14,
  },
  quickFilters: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  typeSegment: {
    flex: 1,
    minHeight: 44,
    flexDirection: 'row',
    padding: 3,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 15,
    backgroundColor: colors.surface,
  },
  typeOption: {
    flex: 1,
    minHeight: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
  },
  typeOptionActive: {
    backgroundColor: colors.ink,
  },
  typeText: {
    color: colors.inkSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  typeTextActive: {
    color: colors.surface,
  },
  filterButton: {
    minWidth: 88,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 15,
    backgroundColor: colors.surface,
  },
  filterButtonOpen: {
    borderColor: colors.blushDeep,
    backgroundColor: colors.blushDeep,
  },
  filterButtonText: {
    color: colors.inkSecondary,
    fontSize: 11,
    fontWeight: '700',
  },
  filterButtonTextOpen: {
    color: colors.surface,
  },
  presets: {
    flexDirection: 'row',
    gap: spacing.xs,
    marginTop: spacing.sm,
  },
  preset: {
    flex: 1,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderRadius: radii.pill,
  },
  archiveToggle: {
    minHeight: 44,
    alignSelf: 'flex-start',
    justifyContent: 'center',
  },
  filterPanel: {
    marginTop: spacing.md,
    padding: spacing.lg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
  },
  filterSection: {
    marginBottom: spacing.lg,
  },
  filterLabel: {
    marginBottom: spacing.sm,
    color: colors.inkSecondary,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  categoryChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
  },
  categoryChip: {
    maxWidth: '100%',
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 11,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    backgroundColor: colors.canvas,
  },
  categoryChipChild: {
    borderRadius: radii.sm,
  },
  categoryChipActive: {
    borderColor: colors.blushDeep,
    backgroundColor: colors.blushDeep,
  },
  categoryChipText: {
    flexShrink: 1,
    color: colors.inkSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  categoryChipTextActive: {
    color: colors.surface,
  },
  childMark: {
    marginRight: 3,
    color: colors.inkTertiary,
    fontSize: 11,
  },
  rangeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  rangeInput: {
    flex: 1,
    minWidth: 0,
    height: 44,
    paddingHorizontal: 12,
    paddingTop: 0,
    paddingBottom: 0,
    paddingVertical: 0,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 13,
    backgroundColor: colors.canvas,
    color: colors.ink,
    fontSize: 12,
    lineHeight: 16,
    includeFontPadding: false,
    textAlignVertical: 'center',
  },
  dateFields: {
    gap: spacing.xs,
  },
  dateRangeLabel: {
    color: colors.inkSecondary,
    fontSize: 12,
  },
  dateRangeField: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 13,
    backgroundColor: colors.canvas,
    height: 46,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 0,
    overflow: 'hidden',
  },
  dateRangeTrigger: {
    flex: 1,
    minWidth: 0,
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingLeft: 11,
  },
  dateRangeText: {
    flex: 1,
    color: colors.ink,
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  dateRangePlaceholder: {
    color: colors.inkTertiary,
  },
  dateRangeClear: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rangeDash: {
    color: colors.inkTertiary,
    fontSize: 12,
  },
  filterError: {
    marginBottom: spacing.md,
    color: colors.danger,
    fontSize: 11,
    lineHeight: 17,
  },
  filterActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  resetButton: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
  },
  resetText: {
    color: colors.inkSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  applyButton: {
    flex: 1,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 14,
    backgroundColor: colors.ink,
  },
  applyButtonDisabled: {
    opacity: 0.38,
  },
  applyText: {
    color: colors.surface,
    fontSize: 12,
    fontWeight: '700',
  },
  resultHeading: {
    gap: spacing.sm,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    marginTop: spacing.xl,
    marginBottom: spacing.md,
  },
  resultTitle: {
    color: colors.ink,
    fontSize: 14,
    fontWeight: '700',
  },
  resultHint: {
    marginTop: 3,
    color: colors.inkTertiary,
    fontSize: 12,
  },
  clearAllButton: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clearAllText: {
    color: colors.blushDeep,
    fontSize: 11,
    fontWeight: '700',
  },
  resultRow: {
    minHeight: 78,
    paddingVertical: spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 18,
    backgroundColor: colors.surface,
  },
  resultRowPressed: {
    backgroundColor: colors.surfaceSunken,
  },
  categoryIcon: {
    width: 42,
    height: 42,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 14,
  },
  resultCopy: {
    flex: 1,
    minWidth: 0,
  },
  resultName: {
    color: colors.ink,
    fontSize: 14,
    fontWeight: '600',
  },
  resultDate: {
    marginTop: 2,
    color: colors.inkSecondary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  resultMeta: {
    marginTop: 4,
    color: colors.inkTertiary,
    fontSize: 11,
  },
  resultAmount: {
    color: colors.ink,
    fontFamily: typography.number,
    fontSize: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  incomeAmount: {
    color: colors.income,
  },
  resultDivider: {
    height: 8,
  },
  empty: {
    alignItems: 'center',
    paddingTop: 34,
    paddingHorizontal: spacing.xl,
    paddingBottom: 40,
  },
  emptyIcon: {
    width: 58,
    height: 58,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 20,
    backgroundColor: colors.blushSoft,
  },
  emptyTitle: {
    marginTop: spacing.lg,
    color: colors.ink,
    fontFamily: typography.display,
    fontSize: 23,
  },
  emptyBody: {
    maxWidth: 270,
    marginTop: 8,
    color: colors.inkSecondary,
    fontSize: 12,
    lineHeight: 19,
    textAlign: 'center',
  },
  emptyAction: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: spacing.md,
    paddingHorizontal: spacing.xl,
    borderRadius: 999,
    backgroundColor: colors.blushSoft,
  },
  emptyActionText: {
    color: colors.blushDeep,
    fontSize: 12,
    fontWeight: '700',
  },
  errorCard: {
    marginBottom: spacing.md,
    padding: spacing.lg,
    borderWidth: 1,
    borderColor: '#E9C7C2',
    borderRadius: 18,
    backgroundColor: '#FFF8F6',
  },
  errorTitle: {
    color: colors.danger,
    fontSize: 14,
    fontWeight: '700',
  },
  retryButton: {
    alignSelf: 'flex-start',
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: spacing.sm,
  },
  retryText: {
    color: colors.blushDeep,
    fontSize: 12,
    fontWeight: '700',
  },
});
