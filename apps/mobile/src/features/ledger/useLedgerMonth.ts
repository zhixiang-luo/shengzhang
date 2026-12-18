import { useCallback, useMemo, useState } from 'react';

import { listCategories, type CategoryRow } from '../../db/categoryRepository';
import type { AppDatabase } from '../../db/DatabaseProvider';
import {
  readLedgerBreakdown,
  readLedgerDays,
  readLedgerSummary,
  readLegacyLedgerDates,
  readTransactionPage,
  type LedgerPageRequest,
} from '../../db/ledgerReadRepository';
import type { TransactionRow } from '../../db/transactionRepository';
import { colors } from '../../theme/tokens';
import { localDateKey, monthRange, shiftMonth, startOfMonth } from '../../utils/date';
import { useLedgerRead } from './useLedgerRead';

export interface LedgerEntryView extends TransactionRow {
  categoryName: string;
  subcategoryName: string | null;
  categoryColor: string;
  categoryIcon: string;
}

export function describeLedgerEntry(transaction: TransactionRow, categories: ReadonlyMap<string, CategoryRow>): LedgerEntryView {
  const category = categories.get(transaction.categoryId);
  const child = transaction.subcategoryId ? categories.get(transaction.subcategoryId) : null;
  return {
    ...transaction,
    categoryName: category?.name ?? '其他',
    subcategoryName: child?.name ?? null,
    categoryColor: category?.color ?? colors.inkTertiary,
    categoryIcon: child?.icon ?? category?.icon ?? 'other',
  };
}

function useMonthSelection() {
  const [month, setMonth] = useState(() => startOfMonth(new Date()));
  const previousMonth = useCallback(() => setMonth((current) => shiftMonth(current, -1)), []);
  const nextMonth = useCallback(() => setMonth((current) => shiftMonth(current, 1)), []);
  const range = useMemo(() => monthRange(month), [month]);
  return { month, range, previousMonth, nextMonth };
}

export interface LedgerDaySection {
  key: string;
  occurredAt: string;
  data: TransactionRow[];
  expenseMinor: number;
  incomeMinor: number;
}

type MonthInfo = {
  summary: Awaited<ReturnType<typeof readLedgerSummary>>;
  days: Awaited<ReturnType<typeof readLedgerDays>>;
  categories: CategoryRow[];
  legacyDates: Awaited<ReturnType<typeof readLegacyLedgerDates>>;
};

export function useLedgerMonth() {
  const { month, range, previousMonth, nextMonth } = useMonthSelection();
  const read = useCallback(async (db: AppDatabase, request: LedgerPageRequest, previous?: MonthInfo) => {
    if (request.cursor && previous) {
      const page = await readTransactionPage(db.$client, range, request, previous.legacyDates);
      return { ...page, info: previous };
    }
    const legacyDates = await readLegacyLedgerDates(db.$client);
    const page = await readTransactionPage(db.$client, range, request, legacyDates);
    const summary = await readLedgerSummary(db.$client, range, legacyDates);
    const days = await readLedgerDays(db.$client, month, legacyDates);
    return { ...page, info: { summary, days, legacyDates, categories: listCategories(db, true) } };
  }, [month, range]);
  const data = useLedgerRead(range.startIso, read);
  const categories = data.snapshot?.info.categories;
  const categoryMap = useMemo(() => new Map(categories?.map((category) => [category.id, category])), [categories]);
  const sections = useMemo(() => {
    if (!data.snapshot) return [];
    const dayTotals = new Map(data.snapshot.info.days.map((total) => [total.day, total]));
    const sectionsByDay = new Map<string, LedgerDaySection>();
    for (const transaction of data.snapshot.rows) {
      const key = localDateKey(transaction.occurredAt);
      let section = sectionsByDay.get(key);
      if (!section) {
        const total = dayTotals.get(key);
        section = {
          key, occurredAt: transaction.occurredAt, data: [],
          expenseMinor: total?.expenseMinor ?? 0, incomeMinor: total?.incomeMinor ?? 0,
        };
        sectionsByDay.set(key, section);
      }
      section.data.push(transaction);
    }
    return Array.from(sectionsByDay.values());
  }, [data.snapshot]);

  return { ...data, month, sections, categoryMap, summary: data.snapshot?.info.summary ?? null, previousMonth, nextMonth };
}

export function useLedgerMonthStats() {
  const { month, range, previousMonth, nextMonth } = useMonthSelection();
  const read = useCallback(async (db: AppDatabase) => {
    const legacyDates = await readLegacyLedgerDates(db.$client);
    const summary = await readLedgerSummary(db.$client, range, legacyDates);
    const previousSummary = await readLedgerSummary(db.$client, monthRange(shiftMonth(month, -1)), legacyDates);
    const days = await readLedgerDays(db.$client, month, legacyDates);
    const categories = listCategories(db, true);
    const breakdown = await readLedgerBreakdown(db.$client, range, legacyDates);
    return { rows: [], nextCursor: null, info: { summary, previousSummary, categories, days, breakdown, legacyDates } };
  }, [month, range]);
  const data = useLedgerRead(range.startIso, read);
  return { ...data, month, previousMonth, nextMonth };
}
