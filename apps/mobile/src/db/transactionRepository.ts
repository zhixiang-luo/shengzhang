import { randomUUID } from 'expo-crypto';
import { and, count, eq, isNull } from 'drizzle-orm';
import type { ResolvedVoiceEntry } from '@shengzhang/domain';

import { backupState, transactions, voiceBatches } from './schema';
import type { AppDatabase } from './schema-types';
import { findCategory } from './categoryRepository';
import {
  buildScreenTransactionRecord,
  saveScreenTransaction,
  type ScreenTransactionInput,
  type ScreenTransactionPersistence,
} from './screenTransaction';
import {
  VoiceSaveError,
  voiceSaveDatabaseError,
} from './voiceSaveError';

export type { ScreenTransactionInput } from './screenTransaction';

export type TransactionRow = typeof transactions.$inferSelect;

export interface TransactionInput {
  type: 'expense' | 'income';
  amountMinor: number;
  categoryId: string;
  subcategoryId: string | null;
  occurredAt: string;
  note: string;
}

export interface VoiceBatchInput {
  requestId: string;
  transcript: string;
  entries: ResolvedVoiceEntry[];
}

class TransactionValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TransactionValidationError';
  }
}

function validateCategorySelection(db: AppDatabase, input: TransactionInput) {
  const category = findCategory(db, input.categoryId);
  if (!category || category.isArchived || category.type !== input.type || category.parentId !== null) {
    throw new TransactionValidationError('请选择有效的账单分类');
  }

  if (input.subcategoryId) {
    const subcategory = findCategory(db, input.subcategoryId);
    if (!subcategory || subcategory.parentId !== category.id || subcategory.isArchived) {
      throw new TransactionValidationError('请选择有效的二级分类');
    }
  }
}

export function createTransaction(db: AppDatabase, input: TransactionInput): string {
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
    throw new Error('金额必须大于 0');
  }
  validateCategorySelection(db, input);

  const now = new Date().toISOString();
  const id = randomUUID();
  db.transaction((tx) => {
    tx.insert(transactions)
      .values({
        id,
        type: input.type,
        amountMinor: input.amountMinor,
        currency: 'CNY',
        categoryId: input.categoryId,
        subcategoryId: input.subcategoryId,
        occurredAt: new Date(input.occurredAt).toISOString(),
        note: input.note.trim(),
        source: 'manual',
        createdAt: now,
        updatedAt: now,
      })
      .run();
    tx.update(backupState)
      .set({ status: 'pending' })
      .where(eq(backupState.id, 1))
      .run();
  });
  return id;
}

export function createScreenTransaction(db: AppDatabase, input: ScreenTransactionInput): string {
  validateCategorySelection(db, {
    type: input.type,
    amountMinor: input.amountMinor,
    categoryId: input.categoryId,
    subcategoryId: input.subcategoryId,
    occurredAt: input.occurredAt,
    note: input.note,
  });
  const now = new Date().toISOString();
  const record = buildScreenTransactionRecord({ ...input, occurredAt: new Date(input.occurredAt).toISOString() }, now);
  let savedId = record.id;

  db.transaction((tx) => {
    savedId = saveScreenTransaction(
      {
        findById(id) {
          return (
            (tx
              .select()
              .from(transactions)
              .where(eq(transactions.id, id))
              .get() as ReturnType<ScreenTransactionPersistence['findById']>) ?? null
          );
        },
        insert(values) {
          tx.insert(transactions).values(values).run();
        },
        markBackupPending() {
          tx.update(backupState)
            .set({ status: 'pending' })
            .where(eq(backupState.id, 1))
            .run();
        },
      },
      record,
    );
  });

  return savedId;
}

export function updateTransaction(db: AppDatabase, id: string, input: TransactionInput) {
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
    throw new Error('金额必须大于 0');
  }
  db.transaction((tx) => {
    const original = tx.select().from(transactions)
      .where(and(eq(transactions.id, id), isNull(transactions.deletedAt))).get();
    if (!original) throw new Error('这笔账单已经不存在');
    // Archived categories are valid historical references, never new selections.
    if (original.type !== input.type || original.categoryId !== input.categoryId ||
        original.subcategoryId !== input.subcategoryId) validateCategorySelection(db, input);
    tx.update(transactions)
      .set({
        type: input.type,
        amountMinor: input.amountMinor,
        categoryId: input.categoryId,
        subcategoryId: input.subcategoryId,
        occurredAt: new Date(input.occurredAt).toISOString(),
        note: input.note.trim(),
        updatedAt: new Date().toISOString(),
      })
      .where(and(eq(transactions.id, id), isNull(transactions.deletedAt)))
      .run();
    tx.update(backupState)
      .set({ status: 'pending' })
      .where(eq(backupState.id, 1))
      .run();
  });
}

export function softDeleteTransaction(db: AppDatabase, id: string) {
  const now = new Date().toISOString();
  db.transaction((tx) => {
    tx.update(transactions)
      .set({ deletedAt: now, updatedAt: now })
      .where(and(eq(transactions.id, id), isNull(transactions.deletedAt)))
      .run();
    tx.update(backupState)
      .set({ status: 'pending' })
      .where(eq(backupState.id, 1))
      .run();
  });
}

export function restoreTransaction(db: AppDatabase, id: string) {
  db.transaction((tx) => {
    tx.update(transactions)
      .set({ deletedAt: null, updatedAt: new Date().toISOString() })
      .where(eq(transactions.id, id))
      .run();
    tx.update(backupState)
      .set({ status: 'pending' })
      .where(eq(backupState.id, 1))
      .run();
  });
}

export function createVoiceBatch(db: AppDatabase, input: VoiceBatchInput): string[] {
  if (input.entries.length === 0 || input.entries.length > 5) {
    throw new VoiceSaveError('invalid_entry', '一次语音需要生成 1–5 笔账单');
  }
  input.entries.forEach((entry) => {
    if (!Number.isSafeInteger(entry.amountMinor) || entry.amountMinor <= 0) {
      throw new VoiceSaveError('invalid_entry', '金额必须大于 0');
    }
    try {
      validateCategorySelection(db, {
        type: entry.type,
        amountMinor: entry.amountMinor,
        categoryId: entry.categoryId,
        subcategoryId: entry.subcategoryId,
        occurredAt: entry.occurredAt,
        note: entry.note,
      });
    } catch (error) {
      if (error instanceof TransactionValidationError) {
        throw new VoiceSaveError('invalid_category', error.message);
      }
      throw voiceSaveDatabaseError(error);
    }
  });

  const now = new Date();
  const nowIso = now.toISOString();
  const ids: string[] = [];

  try {
    db.transaction((tx) => {
      tx.insert(voiceBatches)
        .values({
          requestId: input.requestId,
          transcript: input.transcript,
          entryCount: input.entries.length,
          unresolvedFields: '[]',
          undoExpiresAt: new Date(now.getTime() + 8000).toISOString(),
          createdAt: nowIso,
        })
        .run();

      input.entries.forEach((entry, index) => {
        const id = randomUUID();
        ids.push(id);
        tx.insert(transactions)
          .values({
            id,
            type: entry.type,
            amountMinor: entry.amountMinor,
            currency: 'CNY',
            categoryId: entry.categoryId,
            subcategoryId: entry.subcategoryId,
            occurredAt: new Date(entry.occurredAt).toISOString(),
            note: entry.note.trim(),
            source: 'voice',
            voiceBatchId: input.requestId,
            voiceEntryIndex: index,
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .run();
      });

      tx.update(backupState)
        .set({ status: 'pending' })
        .where(eq(backupState.id, 1))
        .run();
    });
  } catch (error) {
    throw voiceSaveDatabaseError(error);
  }

  return ids;
}

export function softDeleteVoiceBatch(db: AppDatabase, requestId: string) {
  const now = new Date().toISOString();
  db.transaction((tx) => {
    tx.update(transactions)
      .set({ deletedAt: now, updatedAt: now })
      .where(and(eq(transactions.voiceBatchId, requestId), isNull(transactions.deletedAt)))
      .run();
    tx.update(backupState)
      .set({ status: 'pending' })
      .where(eq(backupState.id, 1))
      .run();
  });
}

export function findTransaction(db: AppDatabase, id: string): TransactionRow | null {
  return db
    .select()
    .from(transactions)
    .where(and(eq(transactions.id, id), isNull(transactions.deletedAt)))
    .get() ?? null;
}

export function hasTransactions(db: AppDatabase): boolean {
  return db.select({ id: transactions.id }).from(transactions).where(isNull(transactions.deletedAt)).limit(1).get() !== undefined;
}

export function countTransactions(db: AppDatabase): number {
  return db.select({ count: count() }).from(transactions).where(isNull(transactions.deletedAt)).get()?.count ?? 0;
}
