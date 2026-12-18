import type { SQLiteDatabase } from 'expo-sqlite';
import { activeDateScope, readLegacyLedgerDates } from '../../db/ledgerReadRepository';
import type { AppDatabase } from '../../db/DatabaseProvider';
import { localDateKey } from '../../utils/date';
import type { ImportRow } from './files';

type Original = Pick<ImportRow, 'type' | 'amountMinor' | 'occurredAt' | 'note' | 'category' | 'subcategory'>;
type Comparison = Pick<Original, 'type' | 'amountMinor' | 'occurredAt' | 'note'>;
type Category = { id: string; type: ImportRow['type']; name: string; parentId: string | null };
export type ImportPreviewEntry = {
  row: ImportRow;
  status: 'new' | 'duplicate' | 'possible' | 'changed';
  existing?: Comparison;
  categoryId: string;
  subcategoryId: string | null;
  categoryLabel: string;
};

function original(row: ImportRow): Original {
  const { type, amountMinor, occurredAt, note, category, subcategory } = row;
  return { type, amountMinor, occurredAt, note, category, subcategory };
}

// Tuple encoding preserves the boundaries of user-provided source names and identifiers.
function identityKeys(row: ImportRow, fileHash: string, source: string): string[] {
  const file = `ledger-import.file.${JSON.stringify([fileHash, row.row])}`;
  return row.externalId ? [file, `ledger-import.external.${JSON.stringify([source.trim(), row.externalId])}`] : [file];
}

function possibleKey(row: Comparison) {
  return `${localDateKey(row.occurredAt)}|${row.type}|${row.amountMinor}`;
}

async function readImportHistory(client: SQLiteDatabase, keys: string[]) {
  const history = new Map<string, Original>();
  for (let i = 0; i < keys.length; i += 400) {
    const batch = keys.slice(i, i + 400);
    const records = await client.getAllAsync<{ key: string; value: string }>(
      `SELECT key, value FROM app_settings WHERE key IN (${batch.map(() => '?').join(',')})`, ...batch,
    );
    for (const record of records) history.set(record.key, JSON.parse(record.value) as Original);
  }
  return history;
}

async function matchingTransactions(client: SQLiteDatabase, rows: ImportRow[]) {
  const possible = new Map<string, Comparison>();
  const wanted = new Set(rows.map(possibleKey));
  const times = rows.map(row => new Date(row.occurredAt).getTime());
  const start = new Date(Math.min(...times));
  const end = new Date(Math.max(...times));
  start.setHours(0, 0, 0, 0);
  end.setHours(24, 0, 0, 0);
  const scope = activeDateScope({
    startIso: start.toISOString(), endIso: end.toISOString(),
  }, await readLegacyLedgerDates(client));
  const saved = await client.getAllAsync<Comparison>(
    `SELECT type, note, amount_minor AS amountMinor, occurred_at AS occurredAt
       FROM transactions t WHERE ${scope.conditions.join(' AND ')} ORDER BY occurred_at, id`,
    ...scope.params,
  );
  for (const item of saved) {
    const key = possibleKey(item);
    if (wanted.has(key) && !possible.has(key)) possible.set(key, item);
  }
  return possible;
}

async function classify(client: SQLiteDatabase, rows: ImportRow[], fileHash: string, source: string): Promise<ImportPreviewEntry[]> {
  if (!rows.length) return [];
  const categories = await client.getAllAsync<Category>(
    'SELECT id, type, name, parent_id AS parentId FROM categories WHERE is_archived = 0 ORDER BY sort_order, id',
  );
  const keys = rows.flatMap(row => identityKeys(row, fileHash, source));
  const history = await readImportHistory(client, [...new Set(keys)]);
  const possible = await matchingTransactions(client, rows);

  return rows.map(row => {
    const tops = categories.filter(item => item.type === row.type && item.parentId === null);
    const matched = tops.find(item => item.name === row.category);
    const top = matched ?? tops.find(item => item.id === `${row.type}-other`);
    if (!top) throw new Error(`第 ${row.row} 行没有可用的${row.type === 'expense' ? '支出' : '收入'}分类，请在分类管理中启用“其他”`);
    const child = matched && categories.find(item => item.parentId === matched.id && item.name === row.subcategory);
    const fields = {
      row, categoryId: top.id, subcategoryId: child?.id ?? null,
      categoryLabel: child ? `${top.name} / ${child.name}` : top.name,
    };
    const identities = identityKeys(row, fileHash, source);
    const previous = identities.map(key => history.get(key)).find(item => item !== undefined);
    const input = original(row);
    if (previous) {
      const unchanged = JSON.stringify(previous) === JSON.stringify(input);
      return { ...fields, status: unchanged ? 'duplicate' : 'changed', existing: previous };
    }
    for (const key of identities) history.set(key, input);
    const weakKey = possibleKey(row);
    const existing = possible.get(weakKey);
    if (existing) return { ...fields, status: 'possible', existing };
    possible.set(weakKey, input);
    return { ...fields, status: 'new' };
  });
}

export function previewImport(db: AppDatabase, rows: ImportRow[], fileHash: string, source: string) {
  return classify(db.$client, rows, fileHash, source);
}

export async function commitImport(
  db: AppDatabase, rows: ImportRow[], fileHash: string, source: string,
  selectedRowNumbers: number[], approvedPossible: number[] = [],
): Promise<{ inserted: number; skipped: number }> {
  const selected = new Set(selectedRowNumbers);
  const approved = new Set(approvedPossible);
  let inserted = 0;
  if (selected.size) await db.$client.withExclusiveTransactionAsync(async client => {
    // Expo starts a deferred transaction. Take its writer lock before classifying so two
    // connections (including the Android overlay) cannot race between the read and insert.
    await client.execAsync('PRAGMA busy_timeout = 5000; UPDATE backup_state SET status = status WHERE 0;');
    const preview = await classify(client, rows, fileHash, source);
    const accepted = preview.filter(({ row, status }) => selected.has(row.row) &&
      (status === 'new' || (status === 'possible' && approved.has(row.row))));
    const now = new Date().toISOString();
    // Keep parameter counts below SQLite's historical limit of 999. Batching avoids
    // thousands of individual native SQLite calls for a large spreadsheet.
    for (let i = 0; i < accepted.length; i += 64) {
      const batch = accepted.slice(i, i + 64);
      const transactionValues = batch.map(() => "(lower(hex(randomblob(16))),?,?,?,?,?,?,'manual',?,?)");
      await client.runAsync(
        `INSERT INTO transactions (id,type,amount_minor,category_id,subcategory_id,occurred_at,note,source,created_at,updated_at)
         VALUES ${transactionValues.join(',')}`,
        ...batch.flatMap(({ row, categoryId, subcategoryId }) =>
          [row.type, row.amountMinor, categoryId, subcategoryId, new Date(row.occurredAt).toISOString(), row.note, now, now]),
      );
      const records = batch.flatMap(({ row }) => identityKeys(row, fileHash, source).map(key => [key, JSON.stringify(original(row)), now]));
      await client.runAsync(
        `INSERT INTO app_settings (key,value,updated_at) VALUES ${records.map(() => '(?,?,?)').join(',')}`, ...records.flat(),
      );
    }
    inserted = accepted.length;
    if (inserted) await client.runAsync("UPDATE backup_state SET status = 'pending' WHERE id = 1");
  });
  return { inserted, skipped: rows.length - inserted };
}
