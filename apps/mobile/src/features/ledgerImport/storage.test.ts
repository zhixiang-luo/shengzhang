import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { buildBackupDocument, parseBackupText } from '@shengzhang/domain';

import type { AppDatabase } from '../../db/DatabaseProvider';
import { changeLocalLedger, LedgerChangedError, readLocalSnapshot, readLedgerCounts } from '../../db/dataSafetyRepository';
import { migrateDatabase } from '../../db/migrations';
import type { ImportRow } from './files';
import { commitImport, previewImport } from './storage';

async function createLedger(path = ':memory:', beforeRead?: (sql: string) => void) {
  const sqlite = new DatabaseSync(path);
  type Param = string | number | null;
  const sqlClient = {
    async execAsync(sql: string) { sqlite.exec(sql); },
    async runAsync(sql: string, ...params: Param[]) { return sqlite.prepare(sql).run(...params); },
    async getFirstAsync(sql: string, ...params: Param[]) { return sqlite.prepare(sql).get(...params); },
    async getAllAsync(sql: string, ...params: Param[]) {
      beforeRead?.(sql);
      return sqlite.prepare(sql).all(...params);
    },
    async withTransactionAsync(fn: () => Promise<void>) {
      sqlite.exec('BEGIN');
      try { await fn(); sqlite.exec('COMMIT'); } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
  const client = {
    ...sqlClient,
    async withExclusiveTransactionAsync(fn: (connection: typeof sqlClient) => Promise<void>) {
      await client.withTransactionAsync(() => fn(client));
    },
  };
  const db = { $client: client } as unknown as AppDatabase;
  await migrateDatabase(db.$client);
  return { db, sqlite };
}

const food: ImportRow = {
  row: 2, type: 'expense', amountMinor: 2300, occurredAt: '2026-11-18T04:00:00.000Z',
  note: '午饭', category: '餐饮', subcategory: '午餐', externalId: '001',
};

describe('覆盖前保护本机账本', () => {
  it.each(['restore', 'clear'] as const)('另一连接在确认期间仅改备注也阻止 %s', async kind => {
    const dir = mkdtempSync(join(tmpdir(), 'ledger-confirm-'));
    const path = join(dir, 'test.db');
    const { db, sqlite } = await createLedger(path);
    const other = new DatabaseSync(path);
    try {
      const empty = await readLocalSnapshot(db);
      await commitImport(db, [food], 'one', 'test', [2]);
      const action = kind === 'clear' ? { kind } : { kind, data: empty };
      await expect(changeLocalLedger(db.$client, action, async counts => {
        expect(counts).toMatchObject({
          transactionCount: 1, deletedCount: 0, firstDay: '2026-11-18', lastDay: '2026-11-18',
        });
        other.exec("UPDATE transactions SET note='changed'");
        return true;
      })).rejects.toBeInstanceOf(LedgerChangedError);
      expect(sqlite.prepare('SELECT note FROM transactions').get()).toMatchObject({ note: 'changed' });
      expect(sqlite.isTransaction).toBe(false);
    } finally {
      other.close();
      sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('空账本确认后新增账单会中止，取消覆盖也不写入', async () => {
    const { db, sqlite } = await createLedger();
    try {
      const data = await readLocalSnapshot(db);
      const action = { kind: 'restore' as const, data };
      await expect(changeLocalLedger(db.$client, action, async counts => {
        expect(counts.transactionCount).toBe(0);
        await commitImport(db, [food], 'one', 'test', [2]);
        return true;
      })).rejects.toBeInstanceOf(LedgerChangedError);
      expect(await changeLocalLedger(db.$client, action, async () => false)).toBe(false);
      expect((await readLedgerCounts(db.$client)).transactionCount).toBe(1);
    } finally { sqlite.close(); }
  });

  it('恢复已写完第一批时取消，回滚所有表', async () => {
    const { db, sqlite } = await createLedger();
    try {
      await commitImport(db, [food], 'one', 'test', [2]);
      const original = await readLocalSnapshot(db);
      const transactions = Array.from({ length: 120 }, (_, i) => ({
        ...original.transactions[0]!, id: 'restored-' + i,
      }));
      await expect(changeLocalLedger(db.$client, {
        kind: 'restore', data: { ...original, transactions },
        onProgress(done) { if (done === 64) throw new Error('cancelled'); },
      }, async () => true)).rejects.toThrow('cancelled');
      expect(await readLocalSnapshot(db)).toEqual(original);
      expect(sqlite.isTransaction).toBe(false);
    } finally { sqlite.close(); }
  });

  it('校验备份后按时刻写入 UTC，失败回滚原账本', async () => {
    const { db, sqlite } = await createLedger();
    try {
      await commitImport(db, [food], 'one', 'test', [2]);
      const data = await readLocalSnapshot(db);
      data.transactions[0]!.occurredAt = '2026-11-30T23:30:00+08:00';
      const document = buildBackupDocument({ data, exportedAt: food.occurredAt, appVersion: 'test' });
      const checked = parseBackupText(JSON.stringify(document)).data;
      expect(await changeLocalLedger(db.$client, { kind: 'restore', data: checked }, async () => true)).toBe(true);
      expect((await readLocalSnapshot(db)).transactions[0]?.occurredAt).toBe('2026-11-30T15:30:00.000Z');
      const invalid = { ...checked, transactions: [...checked.transactions, ...checked.transactions] };
      await expect(changeLocalLedger(db.$client, { kind: 'restore', data: invalid }, async () => true)).rejects.toThrow();
      expect((await readLedgerCounts(db.$client)).transactionCount).toBe(1);
    } finally { sqlite.close(); }
  });
});

describe('账本追加导入', () => {
  it('跨文件识别同来源单号，保留原始导入值和用户后续修改', async () => {
    const { db, sqlite } = await createLedger();
    expect(await commitImport(db, [food], 'fileA', '微信', [2])).toEqual({ inserted: 1, skipped: 0 });
    sqlite.exec("UPDATE transactions SET note='修改后的备注'");
    const [same] = await previewImport(db, [food], 'fileB', '微信');
    expect(same.status).toBe('duplicate');
    const changed = { ...food, amountMinor: 2500 };
    const [conflict] = await previewImport(db, [changed], 'fileB', '微信');
    expect(conflict).toMatchObject({ status: 'changed', existing: { amountMinor: 2300 } });
    expect(await commitImport(db, [changed], 'fileB', '微信', [2], [2])).toEqual({ inserted: 0, skipped: 1 });
    expect((await previewImport(db, [changed], 'fileB', '支付宝'))[0].status).toBe('new');
    expect(sqlite.prepare('SELECT note, amount_minor, category_id, subcategory_id FROM transactions').all()).toEqual([
      { note: '修改后的备注', amount_minor: 2300, category_id: 'expense-food', subcategory_id: 'expense-food-2' },
    ]);
    sqlite.exec("UPDATE transactions SET deleted_at='2026-11-19T00:00:00Z'");
    expect((await previewImport(db, [food], 'fileA', '其他来源'))[0].status).toBe('duplicate');
  });

  it('手记和同表近似行需要单独选择才能入账，确认时重新检查', async () => {
    const { db, sqlite } = await createLedger();
    const row = { ...food, category: '未知分类', externalId: '' };
    const rows = [row, { ...row, row: 3 }];
    const preview = await previewImport(db, rows, 'fileA', '外部');
    expect(preview.map((r) => r.status)).toEqual(['new', 'possible']);
    expect(preview[0].categoryLabel).toBe('其他');
    sqlite.prepare(`INSERT INTO transactions (id, type, amount_minor, category_id, occurred_at, note, source, created_at, updated_at)
      VALUES ('manual1','expense',2300,'expense-food',?,'午饭','manual',?,?)`).run(row.occurredAt, row.occurredAt, row.occurredAt);
    expect(await commitImport(db, rows, 'fileA', '外部', [2,3])).toEqual({ inserted: 0, skipped: 2 });
    expect(await commitImport(db, rows, 'fileA', '外部', [2,3], [3])).toEqual({ inserted: 1, skipped: 1 });
    expect((await previewImport(db, rows, 'fileA', '外部')).map((r) => r.status)).toEqual(['possible','duplicate']);
  });

  it('文件内重复及内容变化的同一单号不可重复添加', async () => {
    const { db } = await createLedger();
    const rows = [food, { ...food, row: 3 }, { ...food, row: 4, amountMinor: 2400 }];
    expect((await previewImport(db, rows, 'file', '微信')).map((r) => r.status)).toEqual(['new','duplicate','changed']);
    expect(await commitImport(db, rows, 'file', '微信', [2,3,4], [2,3,4])).toEqual({ inserted: 1, skipped: 2 });
  });

  it('首次导入 200 笔、原文件重试、再导入重排行号的 230 笔，分别新增 200、0、30', async () => {
    const { db, sqlite } = await createLedger();
    const rows = Array.from({ length: 230 }, (_, index) => ({
      ...food, row: index + 2, amountMinor: 1000 + index, externalId: `交易-${index}`,
    }));
    const first = rows.slice(0, 200);
    const selected = first.map(row => row.row);
    expect(await commitImport(db, first, '初次导出', '同一账本', selected)).toEqual({ inserted: 200, skipped: 0 });
    expect(await commitImport(db, first, '初次导出', '同一账本', selected)).toEqual({ inserted: 0, skipped: 200 });
    const expanded = rows.reverse().map((row, index) => ({ ...row, row: index + 2 }));
    const preview = await previewImport(db, expanded, '二次导出', '同一账本');
    expect(preview.filter(entry => entry.status === 'duplicate')).toHaveLength(200);
    expect(await commitImport(db, expanded, '二次导出', '同一账本', expanded.map(row => row.row))).toEqual({ inserted: 30, skipped: 200 });
    expect(sqlite.prepare('SELECT count(*) AS total FROM transactions').get()).toEqual({ total: 230 });
  });

  it('确认前获取 SQLite 写锁；第二个连接重试、应用重开均识别已提交记录', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'shengzhang-import-'));
    const path = join(directory, 'ledger.db');
    let probe: (() => void) | undefined;
    const first = await createLedger(path, () => probe?.());
    const second = await createLedger(path);
    try {
      let competingWriteBlocked = false;
      probe = () => {
        probe = undefined;
        try {
          second.sqlite.exec('BEGIN IMMEDIATE; ROLLBACK');
        } catch (error) {
          if (!(error instanceof Error) || !error.message.includes('locked')) throw error;
          competingWriteBlocked = true;
        }
      };
      await commitImport(first.db, [food], 'file', '外部', [2]);
      expect(competingWriteBlocked).toBe(true);
      expect(await commitImport(second.db, [food], 'file', '外部', [2])).toEqual({ inserted: 0, skipped: 1 });
      const reopened = await createLedger(path);
      try {
        expect((await previewImport(reopened.db, [food], 'newFile', '外部'))[0].status).toBe('duplicate');
      } finally { reopened.sqlite.close(); }
    } finally {
      first.sqlite.close();
      second.sqlite.close();
      rmSync(directory, { recursive: true });
    }
  });

  it('在导出中途提交的账单和导入元数据不会拆入两份备份', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'shengzhang-backup-'));
    const path = join(directory, 'ledger.db');
    let commit: (() => void) | undefined;
    const reader = await createLedger(path, sql => { if (sql.includes('FROM app_settings')) commit?.(); });
    const writer = await createLedger(path);
    try {
      // WAL permits an independent writer to commit while a read snapshot is open.
      writer.sqlite.exec('PRAGMA journal_mode = WAL');
      commit = () => {
        commit = undefined;
        writer.sqlite.exec(`BEGIN;
          INSERT INTO transactions (id,type,amount_minor,category_id,occurred_at,source,created_at,updated_at)
            VALUES ('new','expense',1200,'expense-food','2026-11-19T00:00:00Z','manual','2026-11-19T00:00:00Z','2026-11-19T00:00:00Z');
          INSERT INTO app_settings VALUES ('source-marker','file','2026-11-19T00:00:00Z'); COMMIT`);
      };
      const snapshot = await readLocalSnapshot(reader.db);
      expect(snapshot.transactions).toEqual([]);
      expect(snapshot.appSettings).toEqual([]);
      const next = await readLocalSnapshot(reader.db);
      expect(next.transactions).toHaveLength(1);
      expect(next.appSettings).toHaveLength(1);
    } finally {
      reader.sqlite.close();
      writer.sqlite.close();
      rmSync(directory, { recursive: true });
    }
  });

  it('元数据和账单一起回滚，清空后可重导、恢复备份后仍可查重', async () => {
    const { db, sqlite } = await createLedger();
    const rows = Array.from({ length: 70 }, (_, i) => ({ ...food, row: i + 2, externalId: `id${i}`, amountMinor: 3000 + i }));
    const numbers = rows.map(row => row.row);
    sqlite.exec(`CREATE TRIGGER fail_import BEFORE INSERT ON transactions WHEN NEW.amount_minor = 3069
      BEGIN SELECT RAISE(ABORT,'test rollback'); END`);
    await expect(commitImport(db, rows, 'file', '外部', numbers)).rejects.toThrow('test rollback');
    expect((await readLocalSnapshot(db)).appSettings).toEqual([]);
    expect((await readLocalSnapshot(db)).transactions).toEqual([]);
    sqlite.exec('DROP TRIGGER fail_import');
    await commitImport(db, rows, 'file', '外部', numbers);
    const snapshot = buildBackupDocument({ data: await readLocalSnapshot(db), appVersion: 'test', exportedAt: food.occurredAt });
    const saved = parseBackupText(JSON.stringify(snapshot)).data;
    expect(sqlite.prepare('SELECT status FROM backup_state').get()).toEqual({ status: 'pending' });
    await changeLocalLedger(db.$client, { kind: 'clear' }, async () => true);
    expect((await previewImport(db, rows, 'file', '外部')).filter(r => r.status === 'new')).toHaveLength(70);
    await changeLocalLedger(db.$client, { kind: 'restore', data: saved }, async () => true);
    expect((await previewImport(db, rows, 'other', '外部')).filter(r => r.status === 'duplicate')).toHaveLength(70);
  });
});
