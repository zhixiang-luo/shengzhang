import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { SQLiteDatabase } from 'expo-sqlite';
import { describe, expect, it } from 'vitest';

import { migrateDatabase, migrateToVersion3 } from './migrations';

function createVersion2Database() {
  const database = new DatabaseSync(':memory:');
  database.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE categories (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      parent_id TEXT NULL,
      icon TEXT NOT NULL,
      color TEXT NOT NULL,
      sort_order INTEGER NOT NULL,
      is_preset INTEGER NOT NULL,
      is_archived INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE voice_batches (
      request_id TEXT PRIMARY KEY NOT NULL,
      transcript TEXT NOT NULL,
      entry_count INTEGER NOT NULL,
      unresolved_fields TEXT NOT NULL,
      undo_expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE transactions (
      id TEXT PRIMARY KEY NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('expense', 'income')),
      amount_minor INTEGER NOT NULL CHECK(amount_minor > 0),
      currency TEXT NOT NULL DEFAULT 'CNY',
      category_id TEXT NOT NULL,
      subcategory_id TEXT NULL,
      occurred_at TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL CHECK(source IN ('voice', 'manual')),
      voice_batch_id TEXT NULL,
      voice_entry_index INTEGER NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT NULL,
      FOREIGN KEY (category_id) REFERENCES categories(id),
      FOREIGN KEY (subcategory_id) REFERENCES categories(id),
      FOREIGN KEY (voice_batch_id) REFERENCES voice_batches(request_id)
    );
    CREATE INDEX transactions_occurred_at_idx ON transactions(occurred_at);
    CREATE INDEX transactions_type_occurred_at_idx ON transactions(type, occurred_at);
    CREATE INDEX transactions_category_occurred_at_idx ON transactions(category_id, occurred_at);
    CREATE INDEX transactions_voice_batch_idx ON transactions(voice_batch_id);
    INSERT INTO categories VALUES (
      'food', '餐饮', 'expense', NULL, 'food', '#E89A96', 0, 1, 0,
      '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'
    );
    INSERT INTO transactions VALUES (
      'old-row', 'expense', 2500, 'CNY', 'food', NULL,
      '2026-11-01T04:00:00.000Z', '午饭', 'manual', NULL, NULL,
      '2026-11-01T04:00:00.000Z', '2026-11-01T04:00:00.000Z', NULL
    );
  `);
  return database;
}

describe('screen source migration', () => {
  it('reconciles every old row and permits overlay writes after a v2 upgrade and a v3 reopen', async () => {
    const db = createVersion2Database();
    try {
      db.exec(`
        PRAGMA user_version = 2;
        CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
        CREATE TABLE backup_state (id INTEGER PRIMARY KEY, status TEXT NOT NULL);
        INSERT INTO backup_state VALUES (1, 'none');
        INSERT INTO categories SELECT 'salary','工资','income',NULL,icon,color,1,1,0,created_at,updated_at FROM categories;
        INSERT INTO voice_batches VALUES ('batch','测试',1,'[]','2026-10-01','2026-10-01');
        INSERT INTO transactions
          SELECT 'voice-row','income',4500,currency,'salary',NULL,'2026-11-01T00:00:00+08:00',
            '', 'voice','batch',0,created_at,updated_at,NULL FROM transactions WHERE id='old-row';
        INSERT INTO transactions
          SELECT 'deleted',type,100,currency,category_id,NULL,occurred_at,'','manual',NULL,NULL,
            created_at,updated_at,updated_at FROM transactions WHERE id='old-row';
      `);
      const client = {
        execAsync: async (sql: string) => db.exec(sql),
        getFirstAsync: async (sql: string) => db.prepare(sql).get(),
        runAsync: async (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).run(...args),
      } as unknown as SQLiteDatabase;
      const rows = () => db.prepare('SELECT * FROM transactions ORDER BY id').all();
      const before = rows();
      await migrateDatabase(client);
      expect(rows()).toEqual(before);
      expect(db.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: 3 });
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);

      // Match the columns and backup status written by OverlayLedger.save.
      db.exec(`
        BEGIN IMMEDIATE;
        INSERT INTO transactions
          (id, type, amount_minor, currency, category_id, subcategory_id, occurred_at, note,
           source, voice_batch_id, voice_entry_index, created_at, updated_at, deleted_at)
        VALUES ('screen-row','expense',1200,'CNY','food',NULL,'2026-11-02T00:00:00Z','',
          'screen',NULL,NULL,'2026-11-02T00:00:00Z','2026-11-02T00:00:00Z',NULL);
        UPDATE backup_state SET status='pending' WHERE id=1;
        COMMIT;
      `);
      const after = rows();
      await migrateDatabase(client);
      expect(rows()).toEqual(after);
      expect(db.prepare('SELECT status FROM backup_state WHERE id=1').get()).toMatchObject({ status: 'pending' });
      expect(db.prepare(`SELECT SUM(CASE type WHEN 'expense' THEN -amount_minor ELSE amount_minor END)
        AS net FROM transactions WHERE deleted_at IS NULL`).get()).toMatchObject({ net: 800 });
      expect(db.prepare('PRAGMA integrity_check').get()).toMatchObject({ integrity_check: 'ok' });
    } finally {
      db.close();
    }
  });

  it('preserves existing rows and accepts screen-captured transactions', async () => {
    const database = createVersion2Database();

    await migrateToVersion3({
      async execAsync(sql) {
        database.exec(sql);
      },
    });

    expect(database.prepare('SELECT id, source FROM transactions').get()).toMatchObject({
      id: 'old-row',
      source: 'manual',
    });
    expect(() =>
      database
        .prepare(
          `INSERT INTO transactions
            (id, type, amount_minor, category_id, occurred_at, note, source, created_at, updated_at)
           VALUES (?, 'expense', 2600, 'food', ?, '打车', 'screen', ?, ?)`,
        )
        .run(
          'capture-1',
          '2026-11-12T10:00:00.000Z',
          '2026-11-12T10:00:00.000Z',
          '2026-11-12T10:00:00.000Z',
        ),
    ).not.toThrow();
    database.close();
  });
});
