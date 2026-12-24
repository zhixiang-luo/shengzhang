import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { SQLiteDatabase } from 'expo-sqlite';
import { drizzle } from 'drizzle-orm/expo-sqlite/driver';
import { expect, it, vi } from 'vitest';
import { migrateDatabase } from './migrations';
import { createScreenTransaction, softDeleteTransaction } from './transactionRepository';
import { schema } from './schema';
import { createVoiceBatch, softDeleteVoiceBatch, type VoiceBatchInput } from './transactionRepository';

vi.mock('expo-crypto', async () => ({ randomUUID: (await import('node:crypto')).randomUUID }));

// Run the actual Drizzle queries, transaction boundaries and v3 constraints.
async function fixture(sqlite: DatabaseSync) {
  const client = {
    async execAsync(sql: string) { sqlite.exec(sql); },
    async runAsync(sql: string, ...args: SQLInputValue[]) { return sqlite.prepare(sql).run(...args); },
    async getFirstAsync(sql: string) { return sqlite.prepare(sql).get(); },
    async withTransactionAsync(fn: () => Promise<void>) {
      sqlite.exec('BEGIN');
      try { await fn(); sqlite.exec('COMMIT'); } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
    prepareSync(sql: string) {
      const stmt = sqlite.prepare(sql);
      return {
        executeSync: (args: SQLInputValue[]) => stmt.run(...args),
        executeForRawResultSync: (args: SQLInputValue[]) => {
          stmt.setReturnArrays(true);
          return { getAllSync: () => stmt.all(...args) };
        },
      };
    },
  } as unknown as SQLiteDatabase;
  await migrateDatabase(client);
  return drizzle(client, { schema });
}

const input: VoiceBatchInput = {
  requestId: 'synthetic', transcript: '合成数据',
  entries: [100, 200].map(amountMinor => ({
    type: 'expense', amountMinor, categoryId: 'expense-food', subcategoryId: null,
    categoryName: '餐饮', subcategoryName: null, note: ' 合成 ', occurredAt: '2026-12-20T08:00:00+08:00',
  })),
};

it('reuses an identical committed voice batch, never revives a changed or undone one', async () => {
  const sql = new DatabaseSync(':memory:');
  try {
    const db = await fixture(sql);
    const first = createVoiceBatch(db, input);
    const replay = createVoiceBatch(db, input);
    expect(first.inserted).toBe(true);
    expect(replay).toEqual({ inserted: false, transactionIds: first.transactionIds });
    expect(db.select().from(schema.transactions).all()).toHaveLength(2);
    expect(() => createVoiceBatch(db, { ...input, entries: input.entries.slice().reverse() })).toThrow();
    sql.exec("UPDATE transactions SET note='已改' WHERE voice_entry_index=0");
    expect(() => createVoiceBatch(db, input)).toThrow();
    softDeleteVoiceBatch(db, input.requestId);
    expect(() => createVoiceBatch(db, input)).toThrow();
    expect(db.select().from(schema.transactions).all().every(row => row.deletedAt)).toBe(true);
    expect(createVoiceBatch(db, { ...input, requestId: 'another' }).inserted).toBe(true);
  } finally { sql.close(); }
});

it('rolls back the entire batch on a real write error and permits retry', async () => {
  const sql = new DatabaseSync(':memory:');
  try {
    const db = await fixture(sql);
    sql.exec("CREATE TRIGGER stop_second BEFORE INSERT ON transactions WHEN NEW.voice_entry_index=1 BEGIN SELECT RAISE(ABORT,'constraint failed'); END");
    expect(() => createVoiceBatch(db, input)).toThrow();
    expect(db.select().from(schema.voiceBatches).all()).toEqual([]);
    expect(db.select().from(schema.transactions).all()).toEqual([]);
    sql.exec('DROP TRIGGER stop_second');
    expect(createVoiceBatch(db, input).inserted).toBe(true);
  } finally { sql.close(); }
});

it('classifies capture replays without rewriting or reviving the original', async () => {
  const sql = new DatabaseSync(':memory:');
  try {
    const db = await fixture(sql);
    const bill = { ...input.entries[0]!, captureId: 'one' };
    expect(createScreenTransaction(db, bill)).toMatchObject({ status: 'inserted' });
    sql.exec("UPDATE backup_state SET status='none'");
    expect(createScreenTransaction(db, bill)).toMatchObject({ status: 'existing' });
    expect(createScreenTransaction(db, { ...bill, amountMinor: 800 })).toMatchObject({ status: 'conflict' });
    expect(sql.prepare('SELECT status FROM backup_state').get()).toMatchObject({ status: 'none' });
    sql.exec("UPDATE transactions SET source='manual'");
    expect(createScreenTransaction(db, bill)).toMatchObject({ status: 'conflict' });
    sql.exec("UPDATE transactions SET source='screen'");
    softDeleteTransaction(db, 'one');
    expect(createScreenTransaction(db, bill)).toMatchObject({ status: 'deleted' });
    expect(sql.prepare('SELECT count(*) AS n FROM transactions WHERE deleted_at IS NULL').get()).toMatchObject({ n: 0 });
  } finally { sql.close(); }
});
