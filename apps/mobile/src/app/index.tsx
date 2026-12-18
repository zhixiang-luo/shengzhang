import { formatCents } from '@shengzhang/domain';
import * as SecureStore from 'expo-secure-store';
import { router } from 'expo-router';
import { memo, useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  RefreshControl,
  SectionList,
  StyleSheet,
  Text,
  View,
  type SectionListRenderItem,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BottomDock } from '../components/BottomDock';
import { BrandMark } from '../components/BrandMark';
import { CategoryIcon } from '../components/CategoryIcon';
import { FirstRunGuide } from '../components/FirstRunGuide';
import { Icon } from '../components/Icon';
import { LedgerPageFooter } from '../components/LedgerPageFooter';
import { UndoDeleteBanner } from '../components/UndoDeleteBanner';
import { SwipeableDeleteRow } from '../components/SwipeableDeleteRow';
import { MissingAmountSheet } from '../components/MissingAmountSheet';
import { QuickCaptureReminder } from '../components/QuickCaptureReminder';
import { VoiceCaptureOverlay } from '../components/VoiceCaptureOverlay';
import { VoiceResultSheet } from '../components/VoiceResultSheet';
import { useDatabase } from '../db/DatabaseProvider';
import type { CategoryRow } from '../db/categoryRepository';
import {
  hasTransactions,
  softDeleteTransaction,
  type TransactionRow,
} from '../db/transactionRepository';
import {
  ONBOARDING_VERSION,
  ONBOARDING_VERSION_KEY,
  hasSeenCurrentOnboarding,
  shouldShowFirstRunGuide,
} from '../features/onboarding/onboardingState';
import { describeLedgerEntry, useLedgerMonth, type LedgerDaySection } from '../features/ledger/useLedgerMonth';
import { useVoiceCapture } from '../features/voice/useVoiceCapture';
import { buildManualEntryRecoveryParams } from '../features/voice/voiceRecovery';
import { useUndoDeleteStore } from '../stores/undoStore';
import { colors, radii, spacing, typography } from '../theme/tokens';
import { formatDayHeading, formatMonth, formatTime, localDateKey } from '../utils/date';

const transactionKey = (transaction: TransactionRow) => transaction.id;

export default function LedgerScreen() {
  const db = useDatabase();
  const voice = useVoiceCapture();
  const {
    month,
    sections,
    categoryMap,
    summary,
    loading,
    refreshing,
    loadingMore,
    error,
    pageError,
    refresh,
    loadMore,
    previousMonth,
    nextMonth,
  } = useLedgerMonth();
  const viewMonth = localDateKey(month).slice(0, 7);
  const currentMonth = viewMonth === localDateKey(new Date()).slice(0, 7);
  const openManualEntry = () => router.push({ pathname: '/entry', params: { viewMonth } });
  const [hasSeenOnboarding, setHasSeenOnboarding] = useState<boolean | null>(null);
  const [hasEntries] = useState(() => hasTransactions(db));

  useEffect(() => {
    let mounted = true;
    void SecureStore.getItemAsync(ONBOARDING_VERSION_KEY)
      .then((value) => {
        if (mounted) setHasSeenOnboarding(hasSeenCurrentOnboarding(value));
      })
      .catch(() => {
        if (mounted) setHasSeenOnboarding(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const markOnboardingSeen = () => {
    setHasSeenOnboarding(true);
    void SecureStore.setItemAsync(ONBOARDING_VERSION_KEY, String(ONBOARDING_VERSION)).catch(
      () => {
        // A storage failure may repeat the guide, but must not block recording.
      },
    );
  };

  const openManualRecovery = () => {
    const params = { ...buildManualEntryRecoveryParams(voice.transcript), viewMonth };
    voice.dismissOverlay();
    requestAnimationFrame(() => {
      router.push({ pathname: '/entry', params });
    });
  };

  const guideVisible =
    hasSeenOnboarding !== null &&
    !error &&
    shouldShowFirstRunGuide({
      hasSeen: hasSeenOnboarding,
      loading,
      transactionCount: hasEntries ? 1 : 0,
    });

  const deleteFromList = useCallback((transaction: TransactionRow) => {
    try {
      softDeleteTransaction(db, transaction.id);
    } catch {
      Alert.alert('删除失败', '这笔账还在账本中，请稍后重试。');
      return;
    }
    useUndoDeleteStore.getState().setDeleted(transaction);
    refresh();
  }, [db, refresh]);

  const renderTransaction = useCallback<SectionListRenderItem<TransactionRow, LedgerDaySection>>(
    ({ item, index, section }) => (
      <LedgerTransactionRow
        transaction={item}
        categories={categoryMap}
        first={index === 0}
        last={index === section.data.length - 1}
        onDelete={deleteFromList}
      />
    ),
    [categoryMap, deleteFromList],
  );
  const firstDay = sections[0]?.key;
  const renderDay = useCallback(({ section }: { section: LedgerDaySection }) => (
    <View style={[styles.dayHeading, section.key !== firstDay && styles.dayGroup]}>
      <Text style={styles.dayTitle}>{formatDayHeading(section.occurredAt)}</Text>
      <Text style={styles.dayTotal}>
        {section.expenseMinor > 0 && section.incomeMinor > 0
          ? `收 ${formatCents(section.incomeMinor)} · 支 ${formatCents(section.expenseMinor)}`
          : section.expenseMinor > 0
          ? `−¥${formatCents(section.expenseMinor)}`
          : `+¥${formatCents(section.incomeMinor)}`}
      </Text>
    </View>
  ), [firstDay]);

  const listHeader = (
    <>
      <View style={styles.summary}>
        <View pointerEvents="none" style={styles.summaryDecoration}>
          <View style={styles.summaryOrbLarge} />
          <View style={styles.summaryOrbSmall} />
          <View style={styles.summaryOrbBottom} />
          <View style={styles.summaryContour} />
        </View>
        <View style={styles.summaryContent}>
          <Text style={styles.summaryLabel}>{currentMonth ? '本月' : formatMonth(month)}支出</Text>
          <View style={styles.amountLine}>
            <Text style={styles.currency}>¥</Text>
            <Text style={styles.amount}>{summary ? formatCents(summary.expenseMinor) : '—'}</Text>
          </View>
          <View style={styles.summaryMeta}>
            <Text style={styles.metaText}>收入 ¥{summary ? formatCents(summary.incomeMinor) : '—'}</Text>
            <View style={styles.metaDot} />
            <Text style={styles.metaText}>结余 ¥{summary ? formatCents(summary.balanceMinor) : '—'}</Text>
          </View>
        </View>
      </View>

      {!guideVisible ? <QuickCaptureReminder /> : null}

      {error ? (
        <View style={styles.errorCard}>
          <Text style={styles.errorTitle}>账本没有读出来</Text>
          <Pressable onPress={refresh} style={styles.retryButton}>
            <Text style={styles.retryText}>重试</Text>
          </Pressable>
        </View>
      ) : null}

      {sections.length > 0 ? (
        <View style={styles.dayHeading}>
          <Text style={styles.dayTitle}>账单明细</Text>
          <Pressable accessibilityRole="button" onPress={openManualEntry} style={styles.manualButton}>
            <Icon name="plus" size={15} color={colors.blushDeep} />
            <Text style={styles.manualButtonText}>手动记</Text>
          </Pressable>
        </View>
      ) : null}
    </>
  );

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <View style={styles.header}>
        <View>
          <Text style={styles.eyebrow}>声账 · 我的账本</Text>
          <View style={styles.monthRow}>
            <Pressable onPress={previousMonth} style={styles.monthArrow} accessibilityLabel="上个月">
              <Icon name="chevron-left" size={18} color={colors.inkSecondary} />
            </Pressable>
            <Text style={styles.monthTitle}>{formatMonth(month)}</Text>
            <Pressable onPress={nextMonth} style={styles.monthArrow} accessibilityLabel="下个月">
              <Icon name="chevron-right" size={18} color={colors.inkSecondary} />
            </Pressable>
          </View>
        </View>
        <View style={styles.headerActions}>
          <Pressable
            accessibilityLabel="搜索账单"
            onPress={() => router.push('/search')}
            style={styles.iconButton}
          >
            <Icon name="search" size={20} color={colors.inkSecondary} />
          </Pressable>
          <Pressable
            accessibilityLabel="设置"
            onPress={() => router.push('/settings')}
            style={styles.iconButton}
          >
            <Icon name="settings" size={20} color={colors.inkSecondary} />
          </Pressable>
        </View>
      </View>

      <SectionList<TransactionRow, LedgerDaySection>
        key={month.getTime()}
        contentContainerStyle={styles.scrollContent}
        directionalLockEnabled
        initialNumToRender={16}
        maxToRenderPerBatch={12}
        windowSize={9}
        sections={sections}
        keyExtractor={transactionKey}
        renderItem={renderTransaction}
        renderSectionHeader={renderDay}
        stickySectionHeadersEnabled={false}
        refreshControl={
          <RefreshControl refreshing={refreshing && !loading} onRefresh={refresh} tintColor={colors.blushDeep} />
        }
        onEndReached={pageError ? undefined : loadMore}
        onEndReachedThreshold={1}
        ListHeaderComponent={listHeader}
        ListFooterComponent={<LedgerPageFooter loading={loadingMore} failed={Boolean(pageError)} onRetry={loadMore} />}
        ListEmptyComponent={loading ? (
          <View style={styles.loading}>
            <ActivityIndicator color={colors.blushDeep} />
            <Text style={styles.loadingText}>正在翻开账本</Text>
          </View>
        ) : !error ? (
          <View style={styles.empty}>
            <BrandMark size={82} />
            <Text style={styles.emptyTitle}>{currentMonth ? '本月还没有账单' : formatMonth(month) + '暂无账单'}</Text>
            <Text style={styles.emptyBody}>{currentMonth ? '按住记账说一句，或直接手动添加。' : '新账单默认记在今天。补记时请说出日期，或在手动记账里选择日期。'}</Text>
            <Pressable onPress={openManualEntry} style={styles.emptyButton}>
              <Icon name="plus" size={17} color={colors.surface} />
              <Text style={styles.emptyButtonText}>加一笔</Text>
            </Pressable>
          </View>
        ) : undefined}
        showsVerticalScrollIndicator={false}
      />

      <UndoDeleteBanner onRestored={refresh} />
      <BottomDock
        active="ledger"
        voiceActive={voice.phase === 'recording'}
        onVoiceStart={() => void voice.startHold()}
        onVoiceModeChange={voice.setGestureMode}
        onVoiceEnd={voice.endHold}
        onVoiceManual={() => {
          voice.dismissOverlay();
          openManualEntry();
        }}
      />
      <VoiceCaptureOverlay
        phase={voice.phase}
        transcript={voice.transcript}
        error={voice.error}
        recovery={voice.recovery}
        cancelArmed={voice.cancelArmed}
        manualArmed={voice.manualArmed}
        audioLevel={voice.audioLevel}
        onAllowMicrophone={() => void voice.allowMicrophone()}
        onRetry={voice.retryVoiceRecovery}
        onManualFallback={openManualRecovery}
        onDismiss={voice.dismissOverlay}
      />
      <MissingAmountSheet />
      <VoiceResultSheet onSaved={refresh} />
      <FirstRunGuide
        onDismiss={markOnboardingSeen}
        onManual={() => {
          markOnboardingSeen();
          openManualEntry();
        }}
        visible={guideVisible}
      />
    </SafeAreaView>
  );
}

const LedgerTransactionRow = memo(function LedgerTransactionRow({
  transaction,
  categories,
  first,
  last,
  onDelete,
}: {
  transaction: TransactionRow;
  categories: ReadonlyMap<string, CategoryRow>;
  first: boolean;
  last: boolean;
  onDelete: (transaction: TransactionRow) => void;
}) {
  const entry = describeLedgerEntry(transaction, categories);
  const remove = () => onDelete(transaction);
  return (
    <View style={[styles.transactionCell, first && styles.firstTransaction, last && styles.lastTransaction]}>
      <SwipeableDeleteRow onDelete={remove}>
        <Pressable
          accessibilityActions={[{ name: 'delete', label: '删除账单' }]}
          accessibilityHint="向左滑动可以删除"
          accessibilityLabel={`编辑${entry.note || entry.categoryName}`}
          onAccessibilityAction={(event) => {
            if (event.nativeEvent.actionName === 'delete') remove();
          }}
          onPress={() => router.push({ pathname: '/entry', params: { id: entry.id } })}
          style={({ pressed }) => [styles.transactionRow, !last && styles.transactionDivider, pressed && styles.rowPressed]}
        >
          <View style={[styles.categoryMark, { backgroundColor: `${entry.categoryColor}22` }]}>
            <CategoryIcon color={entry.categoryColor} icon={entry.categoryIcon} size={19} strokeWidth={1.7} />
          </View>
          <View style={styles.transactionCopy}>
            <Text numberOfLines={1} style={styles.transactionTitle}>
              {entry.note || entry.subcategoryName || entry.categoryName}
            </Text>
            <Text style={styles.transactionMeta}>
              {entry.subcategoryName ? `${entry.categoryName} · ${entry.subcategoryName}` : entry.categoryName}
              {' · '}{formatTime(entry.occurredAt)}
            </Text>
          </View>
          <Text style={[styles.transactionAmount, entry.type === 'income' && styles.incomeAmount]}>
            {entry.type === 'income' ? '+' : '−'}¥{formatCents(entry.amountMinor)}
          </Text>
        </Pressable>
      </SwipeableDeleteRow>
    </View>
  );
});

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.canvas,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.sm,
    paddingBottom: spacing.md,
  },
  eyebrow: {
    color: colors.blushDeep,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.2,
  },
  monthRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 2,
    marginLeft: -8,
  },
  monthArrow: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  monthTitle: {
    color: colors.ink,
    fontFamily: typography.display,
    fontSize: 25,
    fontWeight: '500',
    letterSpacing: -0.6,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  iconButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 16,
    backgroundColor: colors.surface,
  },
  scrollContent: {
    paddingHorizontal: spacing.xl,
    paddingBottom: 140,
  },
  summary: {
    marginTop: spacing.sm,
    overflow: 'hidden',
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.xl,
    borderRadius: radii.lg,
    backgroundColor: colors.ink,
  },
  summaryDecoration: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  summaryOrbLarge: {
    position: 'absolute',
    top: -112,
    right: -48,
    width: 230,
    height: 230,
    borderRadius: 115,
    backgroundColor: '#5E4742',
    opacity: 0.7,
  },
  summaryOrbSmall: {
    position: 'absolute',
    top: 18,
    right: 26,
    width: 88,
    height: 88,
    borderRadius: 44,
    backgroundColor: colors.blushDeep,
    opacity: 0.13,
  },
  summaryOrbBottom: {
    position: 'absolute',
    bottom: -116,
    left: -72,
    width: 196,
    height: 196,
    borderRadius: 98,
    backgroundColor: '#7B6057',
    opacity: 0.32,
  },
  summaryContour: {
    position: 'absolute',
    top: 24,
    right: 22,
    width: 70,
    height: 70,
    borderWidth: 1,
    borderColor: 'rgba(255, 253, 248, 0.08)',
    borderRadius: 35,
  },
  summaryContent: {
    position: 'relative',
    zIndex: 1,
  },
  summaryLabel: {
    color: 'rgba(255, 253, 248, 0.62)',
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.6,
  },
  amountLine: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginTop: spacing.sm,
  },
  currency: {
    marginTop: 9,
    marginRight: 6,
    color: colors.blushSoft,
    fontFamily: typography.number,
    fontSize: 20,
  },
  amount: {
    color: colors.surface,
    fontFamily: typography.number,
    fontSize: 43,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    letterSpacing: -1.8,
  },
  summaryMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    marginTop: spacing.md,
  },
  metaText: {
    color: 'rgba(255, 253, 248, 0.62)',
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  metaDot: {
    width: 3,
    height: 3,
    borderRadius: 2,
    backgroundColor: 'rgba(255, 253, 248, 0.28)',
  },
  loading: {
    alignItems: 'center',
    paddingTop: 72,
    gap: 12,
  },
  loadingText: {
    color: colors.inkTertiary,
    fontSize: 12,
  },
  errorCard: {
    marginTop: spacing.xl,
    padding: spacing.xl,
    borderWidth: 1,
    borderColor: '#E9C7C2',
    borderRadius: radii.md,
    backgroundColor: '#FFF8F6',
  },
  errorTitle: {
    color: colors.danger,
    fontSize: 16,
    fontWeight: '700',
  },
  retryButton: {
    alignSelf: 'flex-start',
    marginTop: 13,
    paddingHorizontal: 16,
    minHeight: 44,
    justifyContent: 'center',
    borderRadius: 999,
    backgroundColor: colors.blushSoft,
  },
  retryText: {
    color: colors.blushDeep,
    fontSize: 12,
    fontWeight: '700',
  },
  empty: {
    alignItems: 'center',
    paddingTop: 52,
    paddingHorizontal: spacing.xl,
  },
  emptyTitle: {
    marginTop: spacing.lg,
    color: colors.ink,
    fontFamily: typography.display,
    fontSize: 25,
  },
  emptyBody: {
    maxWidth: 280,
    marginTop: 9,
    color: colors.inkSecondary,
    fontSize: 13,
    lineHeight: 21,
    textAlign: 'center',
  },
  emptyButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    minHeight: 46,
    marginTop: spacing.xl,
    paddingHorizontal: 17,
    borderRadius: 999,
    backgroundColor: colors.ink,
  },
  emptyButtonText: {
    color: colors.surface,
    fontSize: 13,
    fontWeight: '700',
  },
  dayGroup: {
    marginTop: spacing.xxl,
  },
  dayHeading: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.sm,
    paddingHorizontal: 4,
  },
  manualButton: {
    minHeight: 44,
    paddingHorizontal: spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  manualButtonText: {
    color: colors.blushDeep,
    fontSize: 13,
    fontWeight: '600',
  },
  dayTitle: {
    color: colors.ink,
    fontSize: 13,
    fontWeight: '700',
  },
  dayTotal: {
    color: colors.inkSecondary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  transactionCell: {
    overflow: 'hidden',
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  firstTransaction: {
    borderTopWidth: 1,
    borderTopLeftRadius: radii.lg,
    borderTopRightRadius: radii.lg,
  },
  lastTransaction: {
    borderBottomWidth: 1,
    borderBottomLeftRadius: radii.lg,
    borderBottomRightRadius: radii.lg,
  },
  transactionRow: {
    minHeight: 70,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
  },
  transactionDivider: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  rowPressed: {
    backgroundColor: colors.canvas,
  },
  categoryMark: {
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 14,
  },
  transactionCopy: {
    flex: 1,
    marginLeft: spacing.md,
    marginRight: spacing.sm,
  },
  transactionTitle: {
    color: colors.ink,
    fontSize: 14,
    fontWeight: '600',
  },
  transactionMeta: {
    marginTop: 4,
    color: colors.inkTertiary,
    fontSize: 11,
  },
  transactionAmount: {
    color: colors.blushDeep,
    fontFamily: typography.number,
    fontSize: 14,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  incomeAmount: {
    color: colors.income,
  },
});
