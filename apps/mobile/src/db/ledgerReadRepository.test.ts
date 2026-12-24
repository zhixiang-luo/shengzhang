import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { SQLiteDatabase } from 'expo-sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildBackupDocument } from '@shengzhang/domain';
import { noteMatchingVerification, trialRestore } from '../features/dataSafety/trialRestore';
import { readLocalVerification, readSnapshotTables } from './dataSafetyRepository';
import { normalizeLedgerSearchFilters } from '../features/search/ledgerSearch';
import { localDateKey, monthRange } from '../utils/date';
import {
  readLedgerBreakdown,
  readLedgerDays,
  readLedgerSnapshot,
  readLedgerSummary,
  readTransactionPage,
  readTransactionsBetween,
  searchTransactionPage,
} from './ledgerReadRepository';
import { migrateDatabase } from './migrations';

const month = new Date(2026, 10, 1);
const range = monthRange(month);
const midday = new Date(2026, 10, 18, 12).toISOString();
const foodId = 'expense-food';
const lunchId = 'expense-food-lunch';
const incomeId = 'income-salary';
const categories = new Map([
  [foodId, { id: foodId, name: '餐饮', parentId: null }],
  [lunchId, { id: lunchId, name: '午餐', parentId: foodId }],
]);

let sqlite: DatabaseSync;
let client: SQLiteDatabase;

function sqliteClient(connection: DatabaseSync): SQLiteDatabase {
  return {
    execAsync: async (sql: string) => connection.exec(sql),
    runAsync: async (sql: string, ...params: SQLInputValue[]) => connection.prepare(sql).run(...params),
    getFirstAsync: async (sql: string, ...params: SQLInputValue[]) =>
      connection.prepare(sql).get(...params) ?? null,
    getAllAsync: async (sql: string, ...params: SQLInputValue[]) => connection.prepare(sql).all(...params),
    withTransactionAsync: async (callback: () => Promise<void>) => {
      connection.exec('BEGIN');
      try {
        await callback();
        connection.exec('COMMIT');
      } catch (error) {
        connection.exec('ROLLBACK');
        throw error;
      }
    },
  } as unknown as SQLiteDatabase;
}

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:');
  client = sqliteClient(sqlite);
  await migrateDatabase(client);
  sqlite.prepare(`INSERT OR IGNORE INTO categories
    (id, name, type, parent_id, icon, color, sort_order, created_at, updated_at)
    VALUES (?, '午餐', 'expense', ?, 'lunch', '#000000', 0, ?, ?)`) // custom child on older seeds
    .run(lunchId, foodId, midday, midday);
});

it.each(['早餐', '☕'])('sums every match before pagination for %s and separates income', async note => {
  for (let i = 0; i < 310; i++) add('tx-' + i, { note });
  add('pay', { type: 'income', amount: 901, note });
  add('deleted', { note, deleted: true });
  add('excluded');
  const filter = normalizeLedgerSearchFilters({ query: note });
  const page = await searchTransactionPage(client, filter, categories);
  expect(page.rows).toHaveLength(60);
  expect(page).toMatchObject({ total: 311, sums: { expenseMinor: 31000, incomeMinor: 901 } });
  const next = await searchTransactionPage(client, filter, categories, { cursor: page.nextCursor });
  expect(next.sums).toBeNull();
  sqlite.exec("UPDATE transactions SET amount_minor=500 WHERE id='tx-0'");
  expect((await searchTransactionPage(client, filter, categories)).sums?.expenseMinor).toBe(31400);
});

it.each(['', '☕'])('orders recent writes, including a backdated entry, with a stable cursor %s', async query => {
  add('a', { note: '☕', time: '2026-10-01T01:00:00.000Z' });
  add('b', { note: '☕' }); add('c', { note: '☕' });
  sqlite.exec("UPDATE transactions SET created_at='2026-12-20T08:12:00+08:00' WHERE id='a'");
  const filter = normalizeLedgerSearchFilters({ query, recent: true });
  const page = await searchTransactionPage(client, filter, categories, { limit: 1 });
  expect(page.rows.map(r => r.id)).toEqual(['a']);
  expect((await searchTransactionPage(client, filter, categories, { cursor: page.nextCursor })).rows.map(r => r.id)).toEqual(['c', 'b']);
});

it('accepts thousands separators but not comma decimals', () => {
  expect(() => normalizeLedgerSearchFilters({ minAmount: '12,5' })).toThrow('金额格式不正确');
  expect(normalizeLedgerSearchFilters({ minAmount: '1,234.56' }).minAmountMinor).toBe(123456);
});

afterEach(() => sqlite.close());

function add(
  id: string,
  options: {
    type?: 'expense' | 'income';
    amount?: number;
    time?: string;
    note?: string;
    child?: string;
    deleted?: boolean;
  } = {},
) {
  const { type = 'expense', amount = 100, time = midday, note = '', child, deleted } = options;
  sqlite.prepare(`INSERT INTO transactions
    (id, type, amount_minor, category_id, subcategory_id, occurred_at, note,
     source, created_at, updated_at, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?)`)
    .run(id, type, amount, type === 'expense' ? foodId : incomeId, child ?? null, time,
      note, midday, midday, deleted ? midday : null);
}

describe('asynchronous ledger reads', () => {
  it('keeps the same local month, instant order and page boundary across mixed ISO formats', async () => {
    const start = Date.parse(range.startIso);
    const end = Date.parse(range.endIso);
    const offset = (time: number) => new Date(time + 8 * 3600000).toISOString().replace('Z', '+08:00');
    add('early', { time: offset(start + 1000), amount: 500, note: '☕' });
    add('later', { time: new Date(start + 2000).toISOString(), amount: 900, note: '☕' });
    add('end', { time: offset(end - 1000), amount: 2300, note: '☕' });
    add('before', { time: offset(start - 1) });
    add('after', { time: new Date(end).toISOString() });
    expect(await readLedgerSummary(client, range)).toMatchObject({ expenseMinor: 3700, count: 3 });
    expect((await readTransactionsBetween(client, range)).map(row => row.id)).toEqual(['end', 'later', 'early']);
    const first = await readTransactionPage(client, range, { limit: 2 });
    expect(first.rows.map(row => row.id)).toEqual(['end', 'later']);
    const second = await readTransactionPage(client, range, { cursor: first.nextCursor });
    expect(second.rows.map(row => row.id)).toEqual(['early']);
    for (const query of ['', '☕']) {
      const filters = normalizeLedgerSearchFilters({ query });
      const page = await searchTransactionPage(client, filters, categories, { limit: 2 });
      const rest = await searchTransactionPage(client, filters, categories, { cursor: page.nextCursor });
      expect([...page.rows, ...rest.rows].map(row => row.id)).toEqual(
        query ? ['end', 'later', 'early'] : ['after', 'end', 'later', 'early', 'before'],
      );
    }
  });

  it('pages 1,000 transactions with identical dates without gaps and preserves whole-day sums', async () => {
    sqlite.exec('BEGIN');
    for (let index = 0; index < 1000; index += 1) add(`tx-${String(index).padStart(4, '0')}`);
    add('deleted', { deleted: true });
    add('next-month', { time: range.endIso });
    sqlite.exec('COMMIT');

    const first = await readTransactionPage(client, range);
    expect(first.rows).toHaveLength(60);
    expect(first.rows[0]?.id).toBe('tx-0999');
    const ids = first.rows.map(row => row.id);
    let cursor = first.nextCursor;
    while (cursor) {
      const page = await readTransactionPage(client, range, { cursor });
      ids.push(...page.rows.map(row => row.id));
      cursor = page.nextCursor;
    }
    expect(ids).toEqual(Array.from({ length: 1000 }, (_, index) => `tx-${String(999 - index).padStart(4, '0')}`));
    expect(await readLedgerSummary(client, range)).toEqual({ expenseMinor: 100_000, incomeMinor: 0, balanceMinor: -100_000, count: 1000 });
    expect(await readLedgerDays(client, month)).toEqual([
      { day: localDateKey(midday), expenseMinor: 100_000, incomeMinor: 0, count: 1000 },
    ]);
  });

  it('aggregates both levels and reflects edits, soft deletion and undo', async () => {
    add('plain', { amount: 1200 });
    add('lunch', { amount: 1800, child: lunchId });
    add('salary', { amount: 8000, type: 'income' });
    add('before-boundary', { time: new Date(new Date(range.startIso).getTime() - 1).toISOString() });
    add('start-boundary', { amount: 300, time: range.startIso });
    expect(await readLedgerSummary(client, range)).toEqual({ expenseMinor: 3300, incomeMinor: 8000, balanceMinor: 4700, count: 4 });

    sqlite.prepare('UPDATE transactions SET amount_minor = 2000, deleted_at = ? WHERE id = ?').run(midday, 'lunch');
    expect(await readLedgerSummary(client, range)).toMatchObject({ expenseMinor: 1500, count: 3 });
    sqlite.exec("UPDATE transactions SET deleted_at = NULL WHERE id = 'lunch'");
    expect(await readLedgerBreakdown(client, range)).toEqual(expect.arrayContaining([
      { categoryId: foodId, subcategoryId: null, amountMinor: 1500, count: 2 },
      { categoryId: foodId, subcategoryId: lunchId, amountMinor: 2000, count: 1 },
    ]));
  });

  it('only returns the selected month’s unassigned expenses and counts across pages', async () => {
    add('root-one', { note: '食堂', amount: 230 });
    add('root-two', { note: '食堂', amount: 420 });
    add('subcategory', { note: '食堂', child: lunchId });
    add('last-month', { note: '食堂', time: new Date(2026, 9, 31, 23, 59).toISOString() });
    add('deleted', { note: '食堂', deleted: true });
    add('small', { note: '食堂', amount: 50 });
    add('other-note', { note: '零食', amount: 350 });
    const filters = normalizeLedgerSearchFilters({
      query: '食堂', type: 'expense', categoryId: foodId, onlyUnsubdivided: true,
      startDate: '2026-11-01', endDate: '2026-11-30', minAmount: '2.00',
    });
    const first = await searchTransactionPage(client, filters, categories, { limit: 1 });
    expect(first.total).toBe(2);
    expect(first.rows.map(row => row.id)).toEqual(['root-two']);
    const second = await searchTransactionPage(client, filters, categories, { limit: 1, cursor: first.nextCursor });
    expect(second.rows.map(row => row.id)).toEqual(['root-one']);
    expect(second.nextCursor).toBeNull();
  });

  it('preserves Unicode case folding, literal punctuation and archived category names', async () => {
    sqlite.exec(`UPDATE categories SET name = 'École', is_archived = 1 WHERE id = '${lunchId}'`);
    categories.set(lunchId, { id: lunchId, name: 'École', parentId: foodId });
    try {
      add('archived', { child: lunchId, note: '教材' });
      add('note', { note: 'ÉCOLE 50%' });
      add('no-match', { note: 'ECOLE 500' });
      add('non-ascii-fold', { note: 'KELVIN İSTANBUL 10%' });
      const match = async (query: string) => searchTransactionPage(
        client, normalizeLedgerSearchFilters({ query }), categories,
      );
      expect((await match('école')).rows.map(row => row.id)).toEqual(['note', 'archived']);
      expect((await match('50%')).rows.map(row => row.id)).toEqual(['note']);
      expect((await match('kelvin i')).rows.map(row => row.id)).toEqual(['non-ascii-fold']);
    } finally {
      categories.set(lunchId, { id: lunchId, name: '午餐', parentId: foodId });
    }
  });

  it('uses the same local day in summaries, previews and date-only search for older timestamps', async () => {
    const start = new Date(2026, 10, 18);
    const end = new Date(2026, 10, 19);
    add('late-local', { time: '2026-11-18T23:59:50', amount: 200 });
    add('early-local', { time: '2026-11-18T00:00:10', amount: 300 });
    add('utc-income', { time: start.toISOString(), amount: 1000, type: 'income' });
    add('next-day', { time: end.toISOString() });

    const preview = await readTransactionPage(client, { startIso: start.toISOString(), endIso: end.toISOString() });
    expect(preview.rows.map(row => row.id).sort()).toEqual(['early-local', 'late-local', 'utc-income']);
    expect((await readLedgerDays(client, month)).find(day => day.day === '2026-11-18')).toEqual({
      day: '2026-11-18', expenseMinor: 500, incomeMinor: 1000, count: 3,
    });
    const search = await searchTransactionPage(client, normalizeLedgerSearchFilters({
      startDate: '2026-11-18', endDate: '2026-11-18',
    }), categories);
    expect(search.total).toBe(3);
    expect(search.rows.map(row => row.id)).toEqual(preview.rows.map(row => row.id));
  });

  it('reads a consistent result when another connection commits during the refresh', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ledger-read-'));
    const path = join(dir, 'test.db');
    const writer = new DatabaseSync(path);
    const reader = new DatabaseSync(path);
    try {
      writer.exec('CREATE TABLE totals (amount INTEGER); INSERT INTO totals VALUES (100)');
      const readDb = sqliteClient(reader);
      let attempts = 0;
      const value = await readLedgerSnapshot(readDb, async () => {
        const before = await readDb.getFirstAsync<{ amount: number }>('SELECT amount FROM totals');
        if (attempts++ === 0) writer.exec('UPDATE totals SET amount = 200');
        const after = await readDb.getFirstAsync<{ amount: number }>('SELECT amount FROM totals');
        return [before?.amount, after?.amount];
      });
      expect(attempts).toBe(2);
      expect(value).toEqual([200, 200]);
      const controller = new AbortController();
      const cancelled = await readLedgerSnapshot(readDb, async () => {
        controller.abort();
        return 200;
      }, controller.signal);
      expect(cancelled).toBeNull();
    } finally {
      reader.close();
      writer.close();
      rmSync(dir, { recursive: true });
    }
  });
});

it('restores into a private temporary SQLite database, validates all rows and only marks an exact file', async () => {
  add('taxi', { amount: 2300 });
  add('deleted', { deleted: true });
  add('salary', { type: 'income', amount: 30000 });
  const backup = buildBackupDocument({ exportedAt: midday, appVersion: '0.3.4', data: await readSnapshotTables(client) });
  const scratch = new DatabaseSync(':memory:');
  let closed = false;
  const months = await trialRestore(async (name, options) => {
    expect([name, options.useNewConnection]).toEqual([':memory:', true]);
    return Object.assign(sqliteClient(scratch), { databasePath: ':memory:', closeAsync: async () => { scratch.close(); closed = true; } });
  }, backup);
  expect(closed).toBe(true);
  expect(months).toMatchObject([{ count: 2, expense: 2300, income: 30000 }]);
  sqlite.exec("INSERT INTO app_settings VALUES('data-safety.last-export-at','later','later')");
  expect(await noteMatchingVerification(client, backup)).toBe(true);
  expect(await readLocalVerification(client)).toMatchObject({ changed: 0 });
  sqlite.exec("UPDATE transactions SET amount_minor=111 WHERE id='taxi'; UPDATE backup_state SET status='pending'");
  expect(await noteMatchingVerification(client, backup)).toBe(false);
  expect(await readLocalVerification(client)).toMatchObject({ changed: 1 });
  expect(sqlite.prepare("SELECT amount_minor FROM transactions WHERE id='taxi'").get()).toMatchObject({amount_minor:111});
});

it('refuses to run a trial against a persistent connection', async () => {
  add('live');
  const backup = buildBackupDocument({ exportedAt: midday, appVersion: '0.3.4', data: await readSnapshotTables(client) });
  const persistent = Object.assign(client, { databasePath: 'shengzhang.db', closeAsync: async () => undefined });
  await expect(trialRestore(async () => persistent, backup)).rejects.toThrow('临时账本');
  expect((await readSnapshotTables(client)).transactions).toHaveLength(1);
});
