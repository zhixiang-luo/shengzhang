import { parseAmountInput } from '@shengzhang/domain';

import { localDateKey, startOfMonth } from '../../utils/date';

export type SearchTransactionType = 'all' | 'expense' | 'income';
export type LedgerSearchDateField = 'startDate' | 'endDate';
export const datePresets = ['今天', '近7天', '本月', '上月'] as const;

export function presetDates(preset: typeof datePresets[number], now = new Date()) {
  const year = now.getFullYear();
  const month = now.getMonth();
  if (preset === '本月' || preset === '上月') {
    const index = month - (preset === '上月' ? 1 : 0);
    return {
      startDate: localDateKey(new Date(year, index, 1)),
      endDate: localDateKey(new Date(year, index + 1, 0)),
    };
  }
  return {
    startDate: localDateKey(new Date(year, month, now.getDate() - (preset === '今天' ? 0 : 6))),
    endDate: localDateKey(now),
  };
}

export function togglePreset(draft: LedgerSearchDraft, range: ReturnType<typeof presetDates>): LedgerSearchDraft {
  const selected = draft.startDate === range.startDate && draft.endDate === range.endDate;
  return { ...draft, ...(selected ? { startDate: null, endDate: null } : range) };
}

export interface LedgerSearchFilters {
  recent?: boolean;
  query: string;
  type: SearchTransactionType;
  categoryId: string | null;
  onlyUnsubdivided: boolean;
  startDate: string | null;
  endDate: string | null;
  minAmountMinor: number | null;
  maxAmountMinor: number | null;
}

export interface LedgerSearchDraft {
  recent?: boolean;
  query?: string;
  type?: SearchTransactionType;
  categoryId?: string | null;
  onlyUnsubdivided?: boolean;
  startDate?: string | null;
  endDate?: string | null;
  minAmount?: string;
  maxAmount?: string;
}

export interface SearchableLedgerEntry {
  id: string;
  type: 'expense' | 'income';
  amountMinor: number;
  categoryId: string;
  subcategoryId: string | null;
  localDate: string;
  note: string;
}

export interface SearchCategory {
  id: string;
  name: string;
  parentId: string | null;
}

export function statsCategorySearchParams(categoryId: string, categoryName: string, month: Date) {
  return {
    categoryId,
    query: categoryName,
    startDate: localDateKey(startOfMonth(month)),
    endDate: localDateKey(new Date(month.getFullYear(), month.getMonth() + 1, 0)),
  };
}

export function dateFromLocalDateKey(
  value: string | null | undefined,
  fallback = new Date(),
): Date {
  const normalized = value?.trim() ?? '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    const [year, month, day] = normalized.split('-').map(Number);
    const date = new Date(year!, month! - 1, day!);
    if (
      date.getFullYear() === year &&
      date.getMonth() === month! - 1 &&
      date.getDate() === day
    ) {
      return date;
    }
  }
  return new Date(fallback.getFullYear(), fallback.getMonth(), fallback.getDate());
}

export function updateSearchDate(
  draft: LedgerSearchDraft,
  field: LedgerSearchDateField,
  date: Date,
): LedgerSearchDraft {
  return {
    ...draft,
    [field]: localDateKey(date),
  };
}

function parseDate(value: string | null | undefined, label: string): string | null {
  const normalized = value?.trim() ?? '';
  if (!normalized) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    throw new Error(`${label}格式不正确`);
  }
  const [year, month, day] = normalized.split('-').map(Number);
  const date = new Date(Date.UTC(year!, month! - 1, day!));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month! - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new Error(`${label}格式不正确`);
  }
  return normalized;
}

function parseAmount(value: string | undefined, label: string): number | null {
  const normalized = value?.trim() ?? '';
  if (!normalized) return null;
  const raw = /^[¥￥]?\d{1,3}(,\d{3})+(\.\d{1,2})?(元|块)?$/.test(normalized)
    ? normalized.replace(/,/g, '') : normalized;
  const amount = parseAmountInput(raw);
  if (!amount.ok) throw new Error('金额格式不正确');
  return amount.cents;
}

export function normalizeLedgerSearchFilters(input: LedgerSearchDraft): LedgerSearchFilters {
  const query = input.query?.trim().slice(0, 80) ?? '';
  const type = input.type ?? 'all';
  if (!['all', 'expense', 'income'].includes(type)) throw new Error('收支类型不正确');
  const startDate = parseDate(input.startDate, '开始日期');
  const endDate = parseDate(input.endDate, '结束日期');
  if (startDate && endDate && startDate > endDate) {
    throw new Error('开始日期不能晚于结束日期');
  }
  const minAmountMinor = parseAmount(input.minAmount, '最低金额');
  const maxAmountMinor = parseAmount(input.maxAmount, '最高金额');
  if (
    minAmountMinor !== null &&
    maxAmountMinor !== null &&
    minAmountMinor > maxAmountMinor
  ) {
    throw new Error('最低金额不能大于最高金额');
  }
  return {
    ...(input.recent ? { recent: true } : {}),
    query,
    type,
    categoryId: input.categoryId?.trim() || null,
    onlyUnsubdivided: Boolean(input.categoryId && input.onlyUnsubdivided),
    startDate,
    endDate,
    minAmountMinor,
    maxAmountMinor,
  };
}

export function ledgerKeywordMatcher(
  query: string,
  categoryById: ReadonlyMap<string, SearchCategory>,
): (entry: Pick<SearchableLedgerEntry, 'note' | 'categoryId' | 'subcategoryId'>) => boolean {
  const keyword = query.trim().toLowerCase();
  if (!keyword) return () => true;
  if (!keyword.includes('\n')) {
    const matchingCategories = new Set(
      [...categoryById.values()]
        .filter((category) => category.name.toLowerCase().includes(keyword))
        .map((category) => category.id),
    );
    return (entry) => matchingCategories.has(entry.categoryId)
      || (entry.subcategoryId !== null && matchingCategories.has(entry.subcategoryId))
      || entry.note.toLowerCase().includes(keyword);
  }
  return (entry) => {
    const category = categoryById.get(entry.categoryId);
    const subcategory = entry.subcategoryId ? categoryById.get(entry.subcategoryId) : null;
    const haystack = [entry.note, category?.name, subcategory?.name]
      .filter(Boolean)
      .join('\n')
      .toLowerCase();
    return haystack.includes(keyword);
  };
}

export function matchesLedgerSearch(
  entry: SearchableLedgerEntry,
  filters: LedgerSearchFilters,
  categoryById: ReadonlyMap<string, SearchCategory>,
  queryOverride?: string,
): boolean {
  if (!ledgerKeywordMatcher(queryOverride ?? filters.query, categoryById)(entry)) return false;
  if (filters.type !== 'all' && entry.type !== filters.type) return false;
  if (filters.onlyUnsubdivided) {
    if (entry.categoryId !== filters.categoryId || entry.subcategoryId !== null) return false;
  } else if (filters.categoryId) {
    const selected = categoryById.get(filters.categoryId);
    const categoryMatches =
      selected?.parentId === null
        ? entry.categoryId === filters.categoryId
        : entry.subcategoryId === filters.categoryId;
    if (!categoryMatches) return false;
  }
  if (filters.startDate && entry.localDate < filters.startDate) return false;
  if (filters.endDate && entry.localDate > filters.endDate) return false;
  if (filters.minAmountMinor !== null && entry.amountMinor < filters.minAmountMinor) {
    return false;
  }
  if (filters.maxAmountMinor !== null && entry.amountMinor > filters.maxAmountMinor) {
    return false;
  }
  return true;
}

export function countActiveSearchFilters(filters: LedgerSearchFilters): number {
  return [
    filters.query.length > 0,
    filters.type !== 'all',
    filters.categoryId !== null,
    filters.startDate !== null,
    filters.endDate !== null,
    filters.minAmountMinor !== null,
    filters.maxAmountMinor !== null,
  ].filter(Boolean).length;
}
