import type { TransactionType } from '@shengzhang/domain';

export interface ScreenTransactionInput {
  captureId: string;
  type: TransactionType;
  amountMinor: number;
  categoryId: string;
  subcategoryId: string | null;
  occurredAt: string;
  note: string;
}

export interface ScreenTransactionRecord {
  id: string;
  type: TransactionType;
  amountMinor: number;
  currency: 'CNY';
  categoryId: string;
  subcategoryId: string | null;
  occurredAt: string;
  note: string;
  source: 'screen';
  voiceBatchId: null;
  voiceEntryIndex: null;
  createdAt: string;
  updatedAt: string;
  deletedAt: null;
}

export type ScreenSaveStatus = 'inserted' | 'existing' | 'deleted' | 'conflict';
export type ScreenSaveResult = { id: string; status: ScreenSaveStatus };

export interface ScreenTransactionPersistence {
  findById(id: string): (Omit<ScreenTransactionRecord, 'source' | 'deletedAt' | 'currency' | 'voiceBatchId' | 'voiceEntryIndex'> &
    { source: string; deletedAt: string | null; currency: string }) | null;
  insert(record: ScreenTransactionRecord): void;
  markBackupPending(): void;
}

export function buildScreenTransactionRecord(
  input: ScreenTransactionInput,
  now: string,
): ScreenTransactionRecord {
  if (!input.captureId.trim()) throw new Error('屏幕识别草稿缺少标识');
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
    throw new Error('金额必须大于 0');
  }
  return {
    id: input.captureId,
    type: input.type,
    amountMinor: input.amountMinor,
    currency: 'CNY',
    categoryId: input.categoryId,
    subcategoryId: input.subcategoryId,
    occurredAt: input.occurredAt,
    note: input.note.trim(),
    source: 'screen',
    voiceBatchId: null,
    voiceEntryIndex: null,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
}

export function saveScreenTransaction(
  persistence: ScreenTransactionPersistence,
  record: ScreenTransactionRecord,
): ScreenSaveResult {
  const { id } = record;
  const old = persistence.findById(id);
  if (old) {
    if (old.source !== 'screen') return { id, status: 'conflict' };
    if (old.deletedAt !== null) return { id, status: 'deleted' };
    const same = old.type === record.type && old.amountMinor === record.amountMinor &&
      old.currency === record.currency && old.categoryId === record.categoryId &&
      old.subcategoryId === record.subcategoryId && old.note === record.note &&
      Date.parse(old.occurredAt) === Date.parse(record.occurredAt);
    return { id, status: same ? 'existing' : 'conflict' };
  }
  persistence.insert(record);
  persistence.markBackupPending();
  return { id, status: 'inserted' };
}
