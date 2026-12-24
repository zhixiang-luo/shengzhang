import { formatCents } from '@shengzhang/domain';
import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BottomDock } from '../components/BottomDock';
import { CategoryIcon } from '../components/CategoryIcon';
import { Icon } from '../components/Icon';
import type { AppDatabase } from '../db/DatabaseProvider';
import { readTransactionPage, type LedgerCategoryTotal, type LedgerPageRequest } from '../db/ledgerReadRepository';
import { describeLedgerEntry, useLedgerMonthStats } from '../features/ledger/useLedgerMonth';
import { useLedgerRead } from '../features/ledger/useLedgerRead';
import { statsCategorySearchParams } from '../features/search/ledgerSearch';
import { useVoiceSession } from '../features/voice/VoiceSessionProvider';
import { monthKeyFromDate } from '../features/review/useMonthlyReview';
import { trackAnalyticsEvent } from '../services/analytics';
import { colors, radii, spacing, typography } from '../theme/tokens';
import { formatMonth, localDateKey, localDayBoundary } from '../utils/date';

const DAY_PREVIEW_SIZE = 5;

export default function StatsScreen() {
  const voice = useVoiceSession();
  const [selectedDayKey, setSelectedDayKey] = useState<string | null>(null);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);
  const [showDays, setShowDays] = useState(false);
  const {
    month,
    snapshot,
    loading,
    error,
    refresh,
    previousMonth,
    nextMonth,
    goToCurrentMonth,
  } = useLedgerMonthStats();
  const viewMonth = localDateKey(month).slice(0, 7);
  const info = snapshot?.info;
  const readDay = useCallback(async (db: AppDatabase, request: LedgerPageRequest) => {
    if (!selectedDayKey) throw new Error('请先选择日期');
    const page = await readTransactionPage(db.$client, {
      startIso: localDayBoundary(selectedDayKey),
      endIso: localDayBoundary(selectedDayKey, 1),
    }, request);
    return { ...page, info: null };
  }, [selectedDayKey]);
  const dayDetails = useLedgerRead(selectedDayKey, readDay, DAY_PREVIEW_SIZE);

  const changeMonth = (change: () => void) => {
    setSelectedDayKey(null);
    setSelectedCategoryId(null);
    change();
  };

  useEffect(() => {
    trackAnalyticsEvent('stats_opened');
  }, []);

  const categories = info?.categories;
  const categoryMap = useMemo(() => new Map(categories?.map((category) => [category.id, category])), [categories]);
  const dayTotals = info?.days;
  const totalsByDay = useMemo(() => new Map(dayTotals?.map(day => [day.day, day])), [dayTotals]);
  const breakdown = info?.breakdown;
  const topCategories = useMemo(() => {
    const totals = new Map<string, { categoryId: string; amountMinor: number; details: LedgerCategoryTotal[] }>();
    for (const item of breakdown ?? []) {
      const total = totals.get(item.categoryId) ?? { categoryId: item.categoryId, amountMinor: 0, details: [] };
      total.amountMinor += item.amountMinor;
      total.details.push(item);
      totals.set(item.categoryId, total);
    }
    return [...totals.values()].sort((left, right) => right.amountMinor - left.amountMinor);
  }, [breakdown]);
  const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const dailyValues = Array.from({ length: daysInMonth }, (_, index) => {
    const date = new Date(month.getFullYear(), month.getMonth(), index + 1, 12);
    const key = localDateKey(date);
    const total = totalsByDay.get(key);
    return { day: index + 1, key, amountMinor: total?.expenseMinor ?? 0, income: total?.incomeMinor ?? 0 };
  });
  const maxDaily = Math.max(...dailyValues.map((item) => item.amountMinor), 1);
  const maxDay = dailyValues.reduce(
    (current, item) => (item.amountMinor >= current.amountMinor ? item : current),
    dailyValues[0] ?? { day: 1, key: '', amountMinor: 0 },
  );
  const summary = info?.summary;
  const currentMonth = viewMonth === localDateKey(new Date()).slice(0, 7);
  const through = info?.metrics.comparisonThroughDay;
  const percent = info?.metrics.comparison.percent;
  const comparison = percent == null ? '没有支出' : percent === 0 ? '持平' : `${percent > 0 ? '+' : ''}${percent}%`;
  const dailyAverage = info?.metrics.dailyAverageMinor ?? 0;
  const openDay = (day: string) => router.push({ pathname: '/search', params: { startDate: day, endDate: day } });
  const reviewEntry = (
    <Pressable
      accessibilityLabel={`查看${formatMonth(month)}回顾`}
      onPress={() =>
        router.push({
          pathname: '/review',
          params: { month: monthKeyFromDate(month) },
        })
      }
      style={({ pressed }) => [
        styles.reviewEntry,
        pressed && styles.reviewEntryPressed,
      ]}
    >
      <View style={styles.reviewEntryMark}>
        <Text style={styles.reviewEntryMarkText}>月</Text>
      </View>
      <View style={styles.reviewEntryCopy}>
        <Text style={styles.reviewEntryTitle}>{month.getMonth() + 1} 月回顾</Text>
        <Text style={styles.reviewEntryBody}>查看收支亮点，生成隐藏金额的分享卡</Text>
      </View>
      <Icon name="chevron-right" size={17} color={colors.blushDeep} />
    </Pressable>
  );

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <View style={styles.header}>
        <View>
          <Text style={styles.eyebrow}>声账 · 收支统计</Text>
          <Text style={styles.title}>读懂每一笔</Text>
        </View>
        <View style={styles.monthControl}>
          <Pressable onPress={() => changeMonth(previousMonth)} style={styles.monthArrow} accessibilityLabel="上个月">
            <Icon name="chevron-left" size={18} color={colors.inkSecondary} />
          </Pressable>
          <Text style={styles.monthText}>{formatMonth(month)}</Text>
          <Pressable onPress={() => changeMonth(nextMonth)} style={styles.monthArrow} accessibilityLabel="下个月">
            <Icon name="chevron-right" size={18} color={colors.inkSecondary} />
          </Pressable>
          {!currentMonth ? <Pressable accessibilityRole="button" style={styles.dateToggle} onPress={() => changeMonth(goToCurrentMonth)}>
            <Text style={styles.detailActionText}>回到本月</Text>
          </Pressable> : null}
        </View>
      </View>

      <ScrollView key={month.getTime()} contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {loading ? (
          <ActivityIndicator accessibilityLabel="正在读取统计" color={colors.blushDeep} style={styles.empty} />
        ) : null}
        {error ? (
          <Pressable accessibilityRole="button" onPress={refresh} style={styles.detailAction}>
            <Text style={styles.detailActionText}>统计未读出，点此重试</Text>
          </Pressable>
        ) : null}
        {summary && (summary.count === 0 ? (
          <>
            <View style={styles.empty}>
              <Text style={styles.emptyMark}>○</Text>
              <Text style={styles.emptyTitle}>{formatMonth(month)}还没有账单</Text>
              <Pressable accessibilityRole="button" style={styles.detailAction} onPress={() => router.push({ pathname: '/entry', params: { viewMonth } })}>
                <Text style={styles.detailActionText}>{currentMonth ? '手动记一笔' : '手动记一笔，记得选择日期'}</Text>
              </Pressable>
            </View>
            {reviewEntry}
          </>
        ) : (
          <>
            <View style={styles.totalCard}>
              <Text style={styles.totalLabel}>{currentMonth ? '本月' : formatMonth(month)}支出</Text>
              <Text style={styles.total} numberOfLines={1} adjustsFontSizeToFit>¥{formatCents(summary.expenseMinor)}</Text>
              <Text style={styles.totalMeta}>
                收入 ¥{formatCents(summary.incomeMinor)} · 结余 ¥{formatCents(summary.balanceMinor)}
              </Text>
            </View>

            {reviewEntry}

            <View style={styles.metricRow}>
              <View style={styles.metric}>
                <Text style={styles.metricLabel}>{percent == null ? (through ? '上月同期' : '上月') : through ? '较上月同期' : '较上月'}</Text>
                <Text style={styles.metricValue} adjustsFontSizeToFit numberOfLines={1}>{comparison}</Text>
              </View>
              <View style={styles.metric}>
                <Text style={styles.metricLabel}>日均支出</Text>
                <Text style={styles.metricValue} adjustsFontSizeToFit numberOfLines={1}>¥{formatCents(dailyAverage)}</Text>
              </View>
              <View style={styles.metric}>
                <Text style={styles.metricLabel}>最高一天</Text>
                <Text style={styles.metricValue}>
                  {maxDay.amountMinor > 0 ? `${maxDay.day}日` : '—'}
                </Text>
              </View>
            </View>

            {through ? <Text style={styles.periodHint}>同期对比按两个月的 1 日至 {through} 日计算</Text> : null}
            <View style={styles.card}>
              <View style={styles.cardHeading}>
                <Text style={styles.cardTitle}>{showDays ? '每日收支' : '每日支出'}</Text>
                <Pressable accessibilityRole="button" onPress={() => { setShowDays(!showDays); setSelectedDayKey(null); }} style={styles.dateToggle}>
                  <Text style={styles.detailActionText}>{showDays ? '看图表' : '按日查账'}</Text>
                </Pressable>
              </View>
              {showDays ? dailyValues.filter(day => day.amountMinor || day.income).reverse().map(day => (
                <Pressable key={day.key} onPress={() => openDay(day.key)} accessibilityRole="button" style={styles.dailyRow}>
                  <Text style={styles.cardTitle}>{day.day} 日</Text>
                  <View style={styles.dailyAmounts}>
                    {day.income ? <Text style={styles.incomeAmount}>收 ¥{formatCents(day.income)}</Text> : null}
                    {day.amountMinor ? <Text style={styles.dayTransactionAmount}>支 ¥{formatCents(day.amountMinor)}</Text> : null}
                  </View>
                  <Icon name="chevron-right" size={15} color={colors.inkSecondary} />
                </Pressable>
              )) : <>
              <View style={styles.chart}>
                {dailyValues.map((item) => (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${item.day}日支出${formatCents(item.amountMinor)}元，收入${formatCents(item.income)}元`}
                    disabled={!item.amountMinor && !item.income}
                    key={item.day}
                    onPress={() =>
                      setSelectedDayKey((current) => (current === item.key ? null : item.key))
                    }
                    style={[
                      styles.barColumn,
                      selectedDayKey === item.key && styles.barColumnSelected,
                    ]}
                  >
                    <View
                      style={[
                        styles.bar,
                        {
                          height: Math.max(3, Math.round((item.amountMinor / maxDaily) * 104)),
                          opacity: item.amountMinor > 0 || item.income > 0 ? 1 : 0.22,
                          backgroundColor:
                            selectedDayKey === item.key ? colors.blushDeep : !item.amountMinor && item.income ? colors.income : colors.blush,
                        },
                      ]}
                    />
                  </Pressable>
                ))}
              </View>
              <View style={styles.axis}>
                <Text style={styles.axisText}>1日</Text>
                <Text style={styles.axisText}>15日</Text>
                <Text style={styles.axisText}>{daysInMonth}日</Text>
              </View>
              <Text style={styles.periodHint}>点选日期看明细，绿色短线代表当天只有收入</Text>
              </>}

              {selectedDayKey ? (
                <View style={styles.dayDetail}>
                  <View style={styles.dayDetailHeader}>
                    <Text style={styles.dayDetailTitle}>
                      {Number(selectedDayKey.slice(5, 7))}月{Number(selectedDayKey.slice(8, 10))}日
                    </Text>
                    <Pressable
                      accessibilityLabel="关闭日期明细"
                      onPress={() => setSelectedDayKey(null)}
                      style={styles.dayDetailClose}
                    >
                      <Icon name="close" size={15} color={colors.inkTertiary} />
                    </Pressable>
                  </View>
                  {dayDetails.loading ? (
                    <ActivityIndicator accessibilityLabel="正在读取当天账单" color={colors.blushDeep} />
                  ) : null}
                  {dayDetails.error ? (
                    <Pressable accessibilityRole="button" onPress={dayDetails.refresh} style={styles.detailAction}>
                      <Text style={styles.detailActionText}>当天账单未读出，点此重试</Text>
                    </Pressable>
                  ) : null}
                  {dayDetails.snapshot?.rows.map((row) => {
                    const entry = describeLedgerEntry(row, categoryMap);
                    return (
                      <Pressable key={entry.id} style={styles.dayTransaction} accessibilityRole="button"
                        onPress={() => router.push({ pathname: '/entry', params: { id: entry.id, viewMonth } })}>
                        <Text style={styles.dayTransactionName} numberOfLines={2}>
                          {entry.note || entry.subcategoryName || entry.categoryName}
                        </Text>
                        <Text style={[styles.dayTransactionAmount, entry.type === 'income' && styles.incomeAmount]}>
                          {entry.type === 'income' ? '+' : '−'}¥{formatCents(entry.amountMinor)}
                        </Text>
                      </Pressable>
                    );
                  })}
                  {dayDetails.snapshot?.rows.length ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => openDay(selectedDayKey)}
                      style={styles.detailAction}
                    >
                      <Text style={styles.detailActionText}>查看当天全部账单</Text>
                      <Icon name="chevron-right" size={14} color={colors.blushDeep} />
                    </Pressable>
                  ) : null}
                </View>
              ) : null}
            </View>

            <View style={styles.card}>
              <View style={styles.cardHeading}>
                <Text style={styles.cardTitle}>花在了哪里</Text>
                <Text style={styles.cardHint}>按一级分类</Text>
              </View>
              {!topCategories.length ? <Text style={styles.periodHint}>这个月只有收入，暂无支出分类。</Text> : null}
              {topCategories.map((item) => {
                const category = categoryMap.get(item.categoryId);
                const share = summary.expenseMinor > 0 ? item.amountMinor / summary.expenseMinor : 0;
                const selected = selectedCategoryId === item.categoryId;
                return (
                  <View key={item.categoryId}>
                    <Pressable
                      onPress={() =>
                        setSelectedCategoryId((current) =>
                          current === item.categoryId ? null : item.categoryId,
                        )
                      }
                      style={styles.categoryRow}
                    >
                      <View
                        style={[
                          styles.categoryIcon,
                          { backgroundColor: `${category?.color ?? colors.inkTertiary}18` },
                        ]}
                      >
                        <CategoryIcon
                          color={category?.color ?? colors.inkTertiary}
                          icon={category?.icon}
                          size={18}
                          strokeWidth={1.7}
                        />
                      </View>
                      <View style={styles.categoryCopy}>
                        <View style={styles.categoryLabelRow}>
                          <View style={styles.categoryNameRow}>
                            <Text style={styles.categoryName}>{category?.name ?? '其他'}</Text>
                            <Text style={styles.categoryHint}>{selected ? '收起' : '细分'}</Text>
                          </View>
                          <Text style={styles.categoryAmount}>¥{formatCents(item.amountMinor)}</Text>
                        </View>
                        <View style={styles.shareTrack}>
                          <View
                            style={[
                              styles.shareFill,
                              {
                                width: `${Math.max(4, Math.round(share * 100))}%`,
                                backgroundColor: category?.color ?? colors.inkTertiary,
                              },
                            ]}
                          />
                        </View>
                      </View>
                    </Pressable>
                    {selected ? (
                      <View style={styles.subcategoryPanel}>
                        {item.details.map(({ subcategoryId: id, amountMinor }) => {
                          const name = id ? categoryMap.get(id)?.name ?? '历史分类' : '未细分';
                          return (
                            <Pressable
                              key={id ?? 'no-subcategory'}
                              accessibilityRole="button"
                              accessibilityLabel={`${name}，${formatCents(amountMinor)}元，查看明细`}
                              disabled={loading || !!error}
                              onPress={() => router.push({
                                pathname: '/search',
                                params: {
                                  ...statsCategorySearchParams(id ?? item.categoryId, id ? categoryMap.get(id)?.name ?? '' : '', month),
                                  ...(id === null && { onlyUnsubdivided: '1' }),
                                },
                              })}
                              style={styles.subcategoryRow}
                            >
                              <Text style={styles.subcategoryName}>{name}</Text>
                              <Text style={styles.subcategoryAmount}>¥{formatCents(amountMinor)}</Text>
                              <Icon name="chevron-right" size={14} color={colors.inkTertiary} />
                            </Pressable>
                          );
                        })}
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </View>
          </>
        ))}
      </ScrollView>

      <BottomDock
        active="stats"
        month={viewMonth}
        voiceActive={voice.phase === 'recording'}
        onVoiceStart={() => void voice.startHold(viewMonth)}
        onVoiceModeChange={voice.setGestureMode}
        onVoiceEnd={voice.endHold}
        onVoiceManual={() => {
          voice.dismissOverlay();
          router.push({ pathname: '/entry', params: { viewMonth } });
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.canvas,
  },
  header: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.sm,
    paddingBottom: spacing.md,
  },
  eyebrow: {
    color: colors.blushDeep,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.4,
  },
  title: {
    marginTop: 4,
    color: colors.ink,
    fontFamily: typography.display,
    fontSize: 32,
    letterSpacing: -1,
  },
  monthControl: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    marginTop: spacing.sm,
    marginLeft: -10,
  },
  monthArrow: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  monthText: {
    flexShrink: 1,
    color: colors.inkSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  scrollContent: {
    paddingHorizontal: spacing.xl,
    paddingBottom: 140,
  },
  totalCard: {
    padding: spacing.xl,
    borderRadius: radii.lg,
    backgroundColor: colors.blushSoft,
  },
  totalLabel: {
    color: colors.blushDeep,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.6,
  },
  total: {
    marginTop: spacing.sm,
    color: colors.ink,
    fontFamily: typography.number,
    fontSize: 42,
    fontWeight: '600',
    letterSpacing: -1.5,
  },
  totalMeta: {
    marginTop: spacing.sm,
    color: colors.inkSecondary,
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  metricRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: spacing.md,
  },
  reviewEntry: {
    minHeight: 74,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginTop: spacing.md,
    paddingHorizontal: spacing.lg,
    borderWidth: 1,
    borderColor: '#E8CFC9',
    borderRadius: 19,
    backgroundColor: '#FFF8F5',
  },
  reviewEntryPressed: {
    backgroundColor: colors.blushSoft,
  },
  reviewEntryMark: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 14,
    backgroundColor: colors.blushSoft,
  },
  reviewEntryMarkText: {
    color: colors.blushDeep,
    fontFamily: typography.display,
    fontSize: 18,
  },
  reviewEntryCopy: {
    flex: 1,
  },
  reviewEntryTitle: {
    color: colors.ink,
    fontSize: 13,
    fontWeight: '700',
  },
  reviewEntryBody: {
    marginTop: 3,
    color: colors.inkSecondary,
    fontSize: 11,
  },
  metric: {
    flex: 1,
    minHeight: 64,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 16,
    backgroundColor: colors.surface,
  },
  metricLabel: {
    color: colors.inkSecondary,
    fontSize: 11,
  },
  metricValue: {
    marginTop: 6,
    color: colors.ink,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  card: {
    marginTop: spacing.lg,
    padding: spacing.xl,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
  },
  cardHeading: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  cardTitle: {
    color: colors.ink,
    fontSize: 14,
    fontWeight: '700',
  },
  cardHint: {
    color: colors.inkTertiary,
    fontSize: 10,
  },
  periodHint: { color: colors.inkSecondary, fontSize: 11, lineHeight: 17, marginTop: spacing.sm },
  dateToggle: { minHeight: 44, minWidth: 54, justifyContent: 'center', alignItems: 'center' },
  dailyRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 54,
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  dailyAmounts: { flex: 1, alignItems: 'flex-end', gap: 2, paddingVertical: spacing.sm },
  chart: {
    height: 120,
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 3,
    marginTop: spacing.lg,
  },
  barColumn: {
    flex: 1,
    height: '100%',
    alignItems: 'stretch',
    justifyContent: 'flex-end',
    borderRadius: 3,
  },
  barColumnSelected: {
    backgroundColor: colors.blushSoft,
  },
  bar: {
    minHeight: 3,
    borderRadius: 3,
    backgroundColor: colors.blush,
  },
  axis: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 6,
  },
  axisText: {
    color: colors.inkTertiary,
    fontSize: 11,
  },
  dayDetail: {
    marginTop: spacing.lg,
    paddingTop: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  dayDetailHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  dayDetailTitle: {
    color: colors.ink,
    fontSize: 12,
    fontWeight: '700',
  },
  dayDetailClose: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayTransaction: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  dayTransactionName: {
    flex: 1,
    marginRight: spacing.sm,
    color: colors.inkSecondary,
    fontSize: 11,
  },
  detailAction: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  detailActionText: {
    color: colors.blushDeep,
    fontSize: 12,
    fontWeight: '600',
  },
  dayTransactionAmount: {
    color: colors.blushDeep,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  incomeAmount: {
    color: colors.income,
  },
  categoryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: spacing.lg,
    minHeight: 48,
  },
  categoryIcon: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 11,
  },
  categoryCopy: {
    flex: 1,
    marginLeft: spacing.sm,
  },
  categoryLabelRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  categoryNameRow: {
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  categoryHint: {
    color: colors.inkTertiary,
    fontSize: 11,
  },
  categoryName: {
    flexShrink: 1,
    color: colors.ink,
    fontSize: 12,
    fontWeight: '600',
  },
  categoryAmount: {
    color: colors.inkSecondary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  shareTrack: {
    height: 4,
    overflow: 'hidden',
    marginTop: 7,
    borderRadius: 2,
    backgroundColor: colors.surfaceSunken,
  },
  shareFill: {
    height: '100%',
    borderRadius: 2,
  },
  subcategoryPanel: {
    marginTop: 4,
    marginLeft: 16,
    paddingLeft: spacing.md,
    borderLeftWidth: 1,
    borderLeftColor: colors.border,
  },
  subcategoryRow: {
    minHeight: 44,
    gap: spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  subcategoryName: {
    flex: 1,
    color: colors.inkTertiary,
    fontSize: 10,
  },
  subcategoryAmount: {
    color: colors.inkSecondary,
    fontSize: 10,
    fontVariant: ['tabular-nums'],
  },
  empty: {
    alignItems: 'center',
    paddingTop: 120,
  },
  emptyMark: {
    color: colors.blush,
    fontSize: 64,
    lineHeight: 68,
  },
  emptyTitle: {
    marginTop: spacing.md,
    color: colors.ink,
    fontFamily: typography.display,
    fontSize: 24,
  },
  emptyBody: {
    marginTop: spacing.sm,
    color: colors.inkTertiary,
    fontSize: 12,
  },
});
