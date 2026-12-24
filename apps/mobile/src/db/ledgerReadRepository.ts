import type { AmountSummary } from '@shengzhang/domain';
import type { SQLiteDatabase } from 'expo-sqlite';

import {
  ledgerKeywordMatcher,
  type LedgerSearchFilters,
  type SearchCategory,
} from '../features/search/ledgerSearch';
import { localDateKey, localDayBoundary, monthRange } from '../utils/date';
import type { TransactionRow } from './transactionRepository';

export const LEDGER_PAGE_SIZE = 60;

export interface LedgerRange {
  startIso: string;
  endIso: string;
}

export type LedgerCursor = Pick<TransactionRow, 'occurredAt' | 'createdAt' | 'id'>;

export interface LedgerPageRequest {
  limit?: number;
  cursor?: LedgerCursor | null;
  signal?: AbortSignal;
}

export interface LedgerPage {
  rows: TransactionRow[];
  nextCursor: LedgerCursor | null;
}

export interface LedgerSummary extends AmountSummary {
  count: number;
}

export interface LedgerDayTotal extends Omit<LedgerSummary, 'balanceMinor'> {
  day: string;
}

export interface LedgerCategoryTotal {
  categoryId: string;
  subcategoryId: string | null;
  amountMinor: number;
  count: number;
}

type ReadClient = Pick<SQLiteDatabase, 'getAllAsync'>;
type BindValue = string | number;
interface QueryScope {
  recent?: boolean;
  conditions: string[];
  params: BindValue[];
  legacyDates?: LegacyLedgerDates;
}

interface DateLimits {
  startIso: string | null;
  endIso: string | null;
}

interface LegacyLedgerDate {
  value: string;
  time: number;
}

type LegacyLedgerDates = readonly LegacyLedgerDate[];

const TRANSACTION_COLUMNS = `t.id, t.type, t.amount_minor AS amountMinor, t.currency,
  t.category_id AS categoryId, t.subcategory_id AS subcategoryId, t.occurred_at AS occurredAt,
  t.note, t.source, t.voice_batch_id AS voiceBatchId, t.voice_entry_index AS voiceEntryIndex,
  t.created_at AS createdAt, t.updated_at AS updatedAt, t.deleted_at AS deletedAt`;
const AMOUNT_TOTALS = `coalesce(sum(CASE WHEN t.type = 'expense' THEN t.amount_minor ELSE 0 END), 0) AS expenseMinor,
  coalesce(sum(CASE WHEN t.type = 'income' THEN t.amount_minor ELSE 0 END), 0) AS incomeMinor,
  count(*) AS count`;

type SearchCandidate = LedgerCursor & Pick<TransactionRow, 'note' | 'categoryId' | 'subcategoryId' | 'type' | 'amountMinor'>;
const SEARCH_COLUMNS = `t.type, t.amount_minor AS amountMinor, t.id, t.occurred_at AS occurredAt, t.created_at AS createdAt,
  t.note, t.category_id AS categoryId, t.subcategory_id AS subcategoryId`;

const UTC_ISO = "t.occurred_at GLOB '????-??-??T??:??:??.???Z'";

export async function readLedgerSnapshot<T>(db: ReadClient, read: () => Promise<T>, signal?: AbortSignal): Promise<T | null> {
  const revision = async () => (await db.getAllAsync<{ data_version: number }>('PRAGMA data_version'))[0]!.data_version;
  // Check for writes between statements without holding a rollback-journal
  // read lock while JS is between awaits. Saves and undo may run in that gap.
  for (let attempt = 0; attempt < 3 && !signal?.aborted; attempt += 1) {
    const before = await revision();
    if (signal?.aborted) return null;
    const snapshot = await read();
    if (signal?.aborted) return null;
    if (before === await revision()) return snapshot;
  }
  if (signal?.aborted) return null;
  throw new Error('账本正在更新，请重试');
}

// Restored older backups can contain other Date.parse-compatible strings.
// Only read distinct exceptional timestamps, using the existing date index.
export async function readLegacyLedgerDates(db: ReadClient): Promise<LegacyLedgerDates> {
  const rows = await db.getAllAsync<{ value: string }>(
    `SELECT DISTINCT t.occurred_at AS value FROM transactions t WHERE NOT (${UTC_ISO})`,
  );
  return rows.flatMap(({ value }) => {
    const time = Date.parse(value);
    return Number.isFinite(time) ? [{ value, time }] : [];
  });
}

function datesInRange(legacyDates: LegacyLedgerDates, { startIso, endIso }: DateLimits) {
  const start = startIso ? Date.parse(startIso) : -Infinity;
  const end = endIso ? Date.parse(endIso) : Infinity;
  return legacyDates.filter(({ time }) => start <= time && time < end);
}

function dateScope({ startIso, endIso }: DateLimits, legacyDates: LegacyLedgerDates): QueryScope {
  const conditions: string[] = [];
  const params: BindValue[] = [];
  if (startIso !== null) {
    conditions.push('t.occurred_at >= ?');
    params.push(startIso);
  }
  if (endIso !== null) {
    conditions.push('t.occurred_at < ?');
    params.push(endIso);
  }
  if (!legacyDates.length) return { conditions, params };

  conditions.push(UTC_ISO);
  const matching = datesInRange(legacyDates, { startIso, endIso });
  if (!matching.length) return { conditions, params };
  return {
    conditions: [`((${conditions.join(' AND ')}) OR t.occurred_at IN (SELECT value FROM json_each(?)))`],
    params: [...params, JSON.stringify(matching.map(({ value }) => value))],
  };
}

export function activeDateScope(range: LedgerRange, legacyDates: LegacyLedgerDates): QueryScope {
  const { conditions, params } = dateScope(range, legacyDates);
  return { conditions: ['t.deleted_at IS NULL', ...conditions], params, legacyDates };
}

// Keep the direct indexed comparison for canonical UTC databases. For older
// rows use exactly the same JS interpretation for filtering, order and cursor.
function orderTime(scope: QueryScope) {
  if (scope.recent) return 'julianday(t.created_at)';
  return scope.legacyDates?.length ? 'coalesce(mapped.utc, t.occurred_at)' : 't.occurred_at';
}

function afterCursor(scope: QueryScope, cursor?: LedgerCursor | null): QueryScope {
  if (!cursor) return scope;
  if (scope.recent) return {
    ...scope,
    conditions: [...scope.conditions, '(julianday(t.created_at), t.created_at, t.id) < (julianday(?), ?, ?)'],
    params: [...scope.params, cursor.createdAt, cursor.createdAt, cursor.id],
  };
  return {
    ...scope,
    conditions: [...scope.conditions, `(${orderTime(scope)}, t.created_at, t.id) < (?, ?, ?)`],
    params: [...scope.params, new Date(cursor.occurredAt).toISOString(), cursor.createdAt, cursor.id],
  };
}

async function selectRows<T = TransactionRow>(db: ReadClient, scope: QueryScope, limit: number, columns = TRANSACTION_COLUMNS) {
  const dates = scope.legacyDates;
  const mapping = dates?.length
    ? 'WITH mapped(raw, utc) AS MATERIALIZED (SELECT key, value FROM json_each(?))'
    : '';
  const join = dates?.length ? 'LEFT JOIN mapped ON mapped.raw = t.occurred_at' : '';
  const bindings = dates?.length
    ? [JSON.stringify(Object.fromEntries(dates.map(d => [d.value, new Date(d.time).toISOString()])))]
    : [];
  return db.getAllAsync<T>(
    `${mapping} SELECT ${columns} FROM transactions t ${join}
     WHERE ${scope.conditions.join(' AND ')} ORDER BY ${orderTime(scope)} DESC, t.created_at DESC, t.id DESC LIMIT ?`,
    ...bindings, ...scope.params, limit,
  );
}

export async function readTransactionsBetween(db: ReadClient, range: LedgerRange, legacyDates?: LegacyLedgerDates) {
  return selectRows(db, activeDateScope(range, legacyDates ?? await readLegacyLedgerDates(db)), -1);
}

function pageFromRows(rows: TransactionRow[], limit: number): LedgerPage {
  const nextCursor = rows.length > limit ? rows[limit - 1]! : null;
  return { rows: nextCursor ? rows.slice(0, limit) : rows, nextCursor };
}

export async function readTransactionPage(
  db: ReadClient,
  range: LedgerRange,
  { limit = LEDGER_PAGE_SIZE, cursor }: LedgerPageRequest = {},
  legacyDates?: LegacyLedgerDates,
): Promise<LedgerPage> {
  const scope = activeDateScope(range, legacyDates ?? await readLegacyLedgerDates(db));
  return pageFromRows(await selectRows(db, afterCursor(scope, cursor), limit + 1), limit);
}

export async function readLedgerSummary(db: ReadClient, range: LedgerRange, legacyDates?: LegacyLedgerDates): Promise<LedgerSummary> {
  const scope = activeDateScope(range, legacyDates ?? await readLegacyLedgerDates(db));
  const [totals] = await db.getAllAsync<Omit<LedgerSummary, 'balanceMinor'>>(
    `SELECT ${AMOUNT_TOTALS} FROM transactions t WHERE ${scope.conditions.join(' AND ')}`,
    ...scope.params,
  );
  const { expenseMinor, incomeMinor, count } = totals ?? { expenseMinor: 0, incomeMinor: 0, count: 0 };
  return { expenseMinor, incomeMinor, balanceMinor: incomeMinor - expenseMinor, count };
}

export async function readLedgerDays(db: ReadClient, month: Date, legacyDates?: LegacyLedgerDates): Promise<LedgerDayTotal[]> {
  const knownDates = legacyDates ?? await readLegacyLedgerDates(db);
  const year = month.getFullYear();
  const monthIndex = month.getMonth();
  const dayCount = new Date(year, monthIndex + 1, 0).getDate();
  const monthKey = localDateKey(month).slice(0, 7);
  const values = Array.from({ length: dayCount }, (_, index) => {
    const dateKey = `${monthKey}-${String(index + 1).padStart(2, '0')}`;
    return [dateKey, localDayBoundary(dateKey), localDayBoundary(dateKey, 1)];
  });
  const canonical = await db.getAllAsync<LedgerDayTotal>(
    `WITH days(day, start_iso, end_iso) AS (VALUES ${values.map(() => '(?, ?, ?)').join(', ')})
     SELECT days.day, ${AMOUNT_TOTALS}
     FROM days JOIN transactions t ON t.occurred_at >= days.start_iso AND t.occurred_at < days.end_iso
     WHERE t.deleted_at IS NULL ${knownDates.length ? `AND ${UTC_ISO}` : ''}
     GROUP BY days.day`,
    ...values.flat(),
  );
  const matching = datesInRange(knownDates, monthRange(month));
  if (!matching.length) return canonical;

  const older = await db.getAllAsync<LedgerDayTotal>(
    `SELECT json_extract(legacy.value, '$[1]') AS day, ${AMOUNT_TOTALS}
     FROM json_each(?) legacy JOIN transactions t ON t.occurred_at = json_extract(legacy.value, '$[0]')
     WHERE t.deleted_at IS NULL GROUP BY day`,
    JSON.stringify(matching.map(({ value, time }) => [value, localDateKey(new Date(time))])),
  );
  const combined = new Map(canonical.map((day) => [day.day, day]));
  for (const day of older) {
    const current = combined.get(day.day);
    combined.set(day.day, {
      day: day.day,
      expenseMinor: day.expenseMinor + (current?.expenseMinor ?? 0),
      incomeMinor: day.incomeMinor + (current?.incomeMinor ?? 0),
      count: day.count + (current?.count ?? 0),
    });
  }
  return [...combined.values()];
}

export async function readLedgerBreakdown(db: ReadClient, range: LedgerRange, legacyDates?: LegacyLedgerDates): Promise<LedgerCategoryTotal[]> {
  const scope = activeDateScope(range, legacyDates ?? await readLegacyLedgerDates(db));
  return db.getAllAsync<LedgerCategoryTotal>(
    `SELECT t.category_id AS categoryId, t.subcategory_id AS subcategoryId,
       sum(t.amount_minor) AS amountMinor, count(*) AS count
     FROM transactions t WHERE t.type = 'expense' AND ${scope.conditions.join(' AND ')}
     GROUP BY t.category_id, t.subcategory_id ORDER BY max(t.occurred_at) DESC`,
    ...scope.params,
  );
}

function searchScope(filters: LedgerSearchFilters, categories: ReadonlyMap<string, SearchCategory>): QueryScope {
  const conditions = ['t.deleted_at IS NULL'];
  const params: BindValue[] = [];
  function add(condition: string, value: BindValue) {
    conditions.push(condition);
    params.push(value);
  }

  if (filters.type !== 'all') add('t.type = ?', filters.type);
  if (filters.categoryId) {
    const root = filters.onlyUnsubdivided || categories.get(filters.categoryId)?.parentId === null;
    add(root ? 't.category_id = ?' : 't.subcategory_id = ?', filters.categoryId);
    if (filters.onlyUnsubdivided) conditions.push('t.subcategory_id IS NULL');
  }
  if (filters.minAmountMinor !== null) add('t.amount_minor >= ?', filters.minAmountMinor);
  if (filters.maxAmountMinor !== null) add('t.amount_minor <= ?', filters.maxAmountMinor);
  return { conditions, params };
}

export interface LedgerSearchPage extends LedgerPage {
  sums: Pick<LedgerSummary, 'incomeMinor' | 'expenseMinor'> | null;
  total: number | null;
}

export async function searchTransactionPage(
  db: ReadClient,
  filters: LedgerSearchFilters,
  categories: ReadonlyMap<string, SearchCategory>,
  { limit = LEDGER_PAGE_SIZE, cursor, signal }: LedgerPageRequest = {},
  legacyDates?: LegacyLedgerDates,
): Promise<LedgerSearchPage> {
  const scope = searchScope(filters, categories);
  scope.recent = filters.recent === true;
  scope.legacyDates = legacyDates ?? await readLegacyLedgerDates(db);
  if (filters.startDate || filters.endDate) {
    const range = dateScope({
      startIso: filters.startDate ? localDayBoundary(filters.startDate) : null,
      endIso: filters.endDate ? localDayBoundary(filters.endDate, 1) : null,
    }, scope.legacyDates);
    scope.conditions.push(...range.conditions);
    scope.params.push(...range.params);
  }

  const keyword = filters.query.toLowerCase();
  const selectedCategory = filters.categoryId ? categories.get(filters.categoryId) : null;
  const categoryAlreadyMatches = keyword.length > 0 && !keyword.includes('\n') && selectedCategory?.name.toLowerCase().includes(keyword);
  // SQLite folds ASCII. These two Unicode characters also contribute ASCII
  // letters under JS toLowerCase(), so include them in the fast path.
  const sqlKeyword = /^[\p{Script=Han}\x20-\x7e]+$/u.test(keyword);
  if (sqlKeyword && !categoryAlreadyMatches) {
    const note = /[a-z]/.test(keyword)
      ? "lower(replace(replace(t.note, 'K', 'k'), 'İ', 'i' || char(775)))"
      : 't.note';
    const matchingIds = [...categories.values()]
      .filter((category) => category.name.toLowerCase().includes(keyword))
      .map((category) => category.id);
    if (matchingIds.length) {
      const matchingJson = JSON.stringify(matchingIds);
      scope.conditions.push(`(instr(${note}, ?) > 0 OR t.category_id IN (SELECT value FROM json_each(?))
        OR t.subcategory_id IN (SELECT value FROM json_each(?)))`);
      scope.params.push(keyword, matchingJson, matchingJson);
    } else {
      scope.conditions.push(`instr(${note}, ?) > 0`);
      scope.params.push(keyword);
    }
  }

  if (!keyword || sqlKeyword || categoryAlreadyMatches) {
    const rows = await selectRows(db, afterCursor(scope, cursor), limit + 1);
    const sums = cursor || signal?.aborted ? null : (await db.getAllAsync<Pick<LedgerSummary, 'count' | 'expenseMinor' | 'incomeMinor'>>(
      `SELECT ${AMOUNT_TOTALS} FROM transactions t WHERE ${scope.conditions.join(' AND ')}`,
      ...scope.params,
    ))[0] ?? null;
    return { ...pageFromRows(rows, limit), total: sums?.count ?? null, sums };
  }

  const matchesKeyword = ledgerKeywordMatcher(filters.query, categories);
  const batchSize = 256;
  const matchedIds: string[] = [];
  let total = 0;
  const sums = { incomeMinor: 0, expenseMinor: 0 };
  let scanCursor = cursor;
  while (!signal?.aborted) {
    const batch = await selectRows<SearchCandidate>(db, afterCursor(scope, scanCursor), batchSize, SEARCH_COLUMNS);
    for (const row of batch) {
      if (!matchesKeyword(row)) continue;
      total += 1;
      sums[row.type === 'income' ? 'incomeMinor' : 'expenseMinor'] += row.amountMinor;
      if (matchedIds.length <= limit) matchedIds.push(row.id);
      if (cursor && matchedIds.length > limit) break;
    }
    if (batch.length < batchSize || (cursor && matchedIds.length > limit)) break;
    scanCursor = batch[batch.length - 1]!;
  }
  const rows = matchedIds.length && !signal?.aborted ? await selectRows(db, {
    recent: scope.recent,
    legacyDates: scope.legacyDates,
    conditions: ['t.deleted_at IS NULL', 't.id IN (SELECT value FROM json_each(?))'],
    params: [JSON.stringify(matchedIds)],
  }, limit + 1) : [];
  const incomplete = cursor || signal?.aborted;
  return { ...pageFromRows(rows, limit), total: incomplete ? null : total, sums: incomplete ? null : sums };
}
