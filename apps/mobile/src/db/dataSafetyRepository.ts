import type {
  PortableAppSetting,
  PortableBackupData,
  PortableCategory,
  PortableTransaction,
  PortableVoiceBatch,
} from '@shengzhang/domain';
import type { SQLiteDatabase } from 'expo-sqlite';

import {
  clearPortableData,
  replacePortableData,
  type PortableSqlExecutor,
  type RestoreProgress,
} from '../features/dataSafety/portableDatabase';
import type { AppDatabase } from './DatabaseProvider';

const LAST_EXPORT_AT_KEY = 'data-safety.last-export-at';

interface CategoryDbRow extends Omit<PortableCategory, 'isPreset' | 'isArchived'> {
  isPreset: number;
  isArchived: number;
}

function executorFor(database: SQLiteDatabase): PortableSqlExecutor {
  return {
    execAsync: (sql) => database.execAsync(sql),
    runAsync: (sql, ...params) => database.runAsync(sql, ...params),
  };
}

export async function readSnapshotTables(client: SQLiteDatabase): Promise<PortableBackupData> {
  const categoryRows = await client.getAllAsync<CategoryDbRow>(
    `SELECT id, name, type, parent_id AS parentId, icon, color,
            sort_order AS sortOrder, is_preset AS isPreset, is_archived AS isArchived,
            created_at AS createdAt, updated_at AS updatedAt
       FROM categories
      ORDER BY type, parent_id, sort_order, name`,
  );
  const categories: PortableCategory[] = categoryRows.map((row) => ({
    ...row,
    isPreset: row.isPreset === 1,
    isArchived: row.isArchived === 1,
  }));
  const transactions = await client.getAllAsync<PortableTransaction>(
    `SELECT id, type, amount_minor AS amountMinor, currency, category_id AS categoryId,
            subcategory_id AS subcategoryId, occurred_at AS occurredAt, note, source,
            voice_batch_id AS voiceBatchId, voice_entry_index AS voiceEntryIndex,
            created_at AS createdAt, updated_at AS updatedAt, deleted_at AS deletedAt
       FROM transactions
      ORDER BY occurred_at, created_at`,
  );
  const voiceBatches = await client.getAllAsync<PortableVoiceBatch>(
    `SELECT request_id AS requestId, transcript, entry_count AS entryCount,
            unresolved_fields AS unresolvedFields, undo_expires_at AS undoExpiresAt,
            created_at AS createdAt
       FROM voice_batches
      ORDER BY created_at`,
  );
  const appSettings = await client.getAllAsync<PortableAppSetting>(
    `SELECT key, value, updated_at AS updatedAt
       FROM app_settings
      ORDER BY key`,
  );
  return { categories, transactions, voiceBatches, appSettings };
}

export async function readLocalSnapshot(db: AppDatabase): Promise<PortableBackupData> {
  // A ledger import can commit between these four SELECTs. All tables must
  // represent the same instant or a backup may contain orphaned import keys.
  let snapshot!: PortableBackupData;
  if (process.env.EXPO_OS === 'web') {
    await db.$client.withTransactionAsync(async () => { snapshot = await readSnapshotTables(db.$client); });
  } else {
    await db.$client.withExclusiveTransactionAsync(async client => { snapshot = await readSnapshotTables(client); });
  }
  return snapshot;
}

export interface LedgerCounts {
  transactionCount: number;
  categoryCount: number;
}

export interface LedgerPreview extends LedgerCounts {
  deletedCount: number;
  firstDay: string | null;
  lastDay: string | null;
}

// Only calculate the range for destructive previews. Use the same Beijing
// calendar as the backup description and omit uncertain legacy ranges.
async function readLedgerPreview(client: SQLiteDatabase): Promise<LedgerPreview> {
  const preview = await client.getFirstAsync<LedgerPreview>(
    `SELECT count(*) - count(deleted_at) AS transactionCount,
            count(deleted_at) AS deletedCount,
            (SELECT count(*) FROM categories) AS categoryCount,
            CASE WHEN count(day) = count(*) - count(deleted_at) THEN min(day) END AS firstDay,
            CASE WHEN count(day) = count(*) - count(deleted_at) THEN max(day) END AS lastDay
       FROM (SELECT deleted_at, CASE WHEN deleted_at IS NULL THEN date(occurred_at, '+8 hours') END AS day
               FROM transactions)`,
  );
  if (!preview) throw new Error('无法读取账本');
  return preview;
}

export async function readLedgerCounts(client: SQLiteDatabase): Promise<LedgerCounts> {
  const counts = await client.getFirstAsync<LedgerCounts>(
    `SELECT (SELECT count(*) FROM transactions WHERE deleted_at IS NULL) AS transactionCount,
            (SELECT count(*) FROM categories) AS categoryCount`,
  );
  if (!counts) throw new Error('无法读取账本');
  return counts;
}

export class LedgerChangedError extends Error {
  constructor() {
    super('确认期间账本有变化，本次操作已停止。请核对最新账本后重试。');
  }
}

export async function readRevision(client: SQLiteDatabase) {
  // data_version only compares commits on other connections. Include writes
  // on this handle as well. Both checks must use the very same connection.
  const stamp = await client.getFirstAsync<{ revision: number; writes: number }>(
    'SELECT data_version AS revision, total_changes() AS writes FROM pragma_data_version',
  );
  if (!stamp || !Number.isInteger(stamp.revision) || !Number.isInteger(stamp.writes)) {
    throw new Error('无法确认账本状态');
  }
  return `${stamp.revision}/${stamp.writes}`;
}

export async function changeLocalLedger(
  client: SQLiteDatabase,
  action: { kind: 'restore'; data: PortableBackupData; onProgress?: RestoreProgress } | { kind: 'clear' },
  confirm: (counts: LedgerPreview) => Promise<boolean>,
): Promise<boolean> {
  const revision = await readRevision(client);
  const counts = await readLedgerPreview(client);
  if (revision !== await readRevision(client)) throw new LedgerChangedError();
  if (!(await confirm(counts))) return false;

  // Reserve the writer only after the dialogs. No writer can slip between
  // validation and replacement. The caller owns a dedicated connection.
  await client.execAsync('BEGIN IMMEDIATE');
  try {
    if (revision !== await readRevision(client)) throw new LedgerChangedError();
    const executor = executorFor(client);
    if (action.kind === 'restore') await replacePortableData(executor, action.data, action.onProgress);
    else await clearPortableData(executor);
    await client.execAsync("UPDATE backup_state SET checksum = NULL, last_backup_at = NULL WHERE id = 1 AND checksum LIKE 'local-verified:%'");
    await client.execAsync('COMMIT');
    return true;
  } catch (error) {
    await client.execAsync('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

export async function readLastExportAt(db: AppDatabase): Promise<string | null> {
  const row = await db.$client.getFirstAsync<{ value: string }>(
    'SELECT value FROM app_settings WHERE key = ?',
    LAST_EXPORT_AT_KEY,
  );
  return row?.value ?? null;
}

// The system share sheet cannot attest that the file was saved.
export async function markBackupShareRequested(db: AppDatabase, exportedAt: string) {
  await db.$client.runAsync(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    LAST_EXPORT_AT_KEY,
    exportedAt,
    exportedAt,
  );
}

export async function readLocalVerification(client: SQLiteDatabase) {
  return client.getFirstAsync<{ verifiedAt: string; changed: number }>(
    `SELECT last_backup_at AS verifiedAt, status = 'pending' AS changed FROM backup_state
      WHERE id = 1 AND checksum LIKE 'local-verified:%' AND last_backup_at IS NOT NULL`,
  );
}
