import type { BackupDocumentV1, PortableBackupData } from '@shengzhang/domain';
import type { SQLiteDatabase } from 'expo-sqlite';

import { LedgerChangedError, readRevision, readSnapshotTables } from '../../db/dataSafetyRepository';
import { migrateDatabase } from '../../db/migrations';
import { replacePortableData } from './portableDatabase';

function sameTable<T extends object>(a: T[], b: T[], key: (row: T) => string) {
  if (a.length !== b.length) return false;
  const existing = new Map(a.map(row => [key(row), row]));
  return b.every(row => {
    const found = existing.get(key(row));
    return found && (Object.keys(row) as (keyof T)[]).every(k => found[k] === row[k]);
  });
}

export function sameLedger(a: PortableBackupData, b: PortableBackupData, ignoreShareTime = false) {
  const relevant = (data: PortableBackupData) => ignoreShareTime
    ? data.appSettings.filter(s => s.key !== 'data-safety.last-export-at') : data.appSettings;
  return sameTable(a.transactions, b.transactions, row => row.id)
    && sameTable(a.categories, b.categories, row => row.id)
    && sameTable(a.voiceBatches, b.voiceBatches, row => row.requestId)
    && sameTable(relevant(a), relevant(b), row => row.key);
}

/** Never accept the live handle as a restore target. Only the disposable database gets replaced. */
export async function trialRestore(open: (name: ':memory:', options: { useNewConnection: true }) => Promise<SQLiteDatabase>,
  backup: BackupDocumentV1) {
  const scratch = await open(':memory:', { useNewConnection: true });
  try {
    if (scratch.databasePath !== ':memory:') throw new Error('无法打开临时账本');
    await migrateDatabase(scratch);
    await scratch.withTransactionAsync(async () => {
      await replacePortableData(scratch, backup.data);
    });
    if (!sameLedger(await readSnapshotTables(scratch), backup.data)) throw new Error('试恢复后账目与原文件不一致');
    const monthly = await scratch.getAllAsync<{ month: string; count: number; expense: number; income: number }>(
      `SELECT strftime('%Y-%m', occurred_at, '+8 hours') AS month, count(*) AS count,
        sum(CASE WHEN type = 'expense' THEN amount_minor ELSE 0 END) AS expense,
        sum(CASE WHEN type = 'income' THEN amount_minor ELSE 0 END) AS income
       FROM transactions WHERE deleted_at IS NULL GROUP BY 1 ORDER BY 1 DESC`);
    return monthly;
  } finally {
    await scratch.closeAsync();
  }
}

// The share timestamp is written after export. Everything else must match,
// including deleted records and category settings. Reserve a writer only for
// the final stamp, never while opening a file or displaying a dialog.
export async function noteMatchingVerification(client: SQLiteDatabase, backup: BackupDocumentV1) {
  const observed = await readRevision(client);
  const actual = await readSnapshotTables(client);
  if (await readRevision(client) !== observed) throw new LedgerChangedError();
  if (!sameLedger(actual, backup.data, true)) return false;
  await client.execAsync('BEGIN IMMEDIATE');
  try {
    if (await readRevision(client) !== observed) throw new LedgerChangedError();
    const result = await client.runAsync(
      "UPDATE backup_state SET checksum = ?, last_backup_at = ?, status = 'none' WHERE id=1 AND status IN ('pending', 'none')",
      'local-verified:' + backup.checksum, new Date().toISOString(),
    );
    if (result.changes !== 1) throw new Error('本次验证结果未能记录');
    await client.execAsync('COMMIT');
    return true;
  } catch (err) {
    await client.execAsync('ROLLBACK').catch(() => undefined);
    throw err;
  }
}
