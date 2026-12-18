import { buildBackupDocument } from '@shengzhang/domain';
import { describe, expect, it } from 'vitest';

import {
  buildClearConfirmation,
  buildRestoreConfirmation,
  describeBackup,
  formatDataSafetyError,
  formatLastExportAt,
} from './dataSafetyMessages';

const backup = buildBackupDocument({
  exportedAt: '2026-11-05T08:00:00.000Z',
  appVersion: '0.1.7',
  data: {
    categories: [],
    transactions: [],
    voiceBatches: [],
    appSettings: [],
  },
});

const current = { transactionCount: 8, categoryCount: 5, firstDay: null, lastDay: null, deletedCount: 0 };

describe('data safety messages', () => {
  it('describes a backup before restoring', () => {
    expect(buildRestoreConfirmation(backup, current)).toEqual({
      title: '恢复这份备份？',
      message:
        '备份包含 0 笔可见账单、0 个分类，导出于 2026-11-05 16:00。\n\n本机现有 8 笔可见账单、5 个分类。恢复会替换本机账本、分类和历史记录，无法撤销。',
    });
  });

  it('does not promise that a ledger with no visible transactions is safe to overwrite', () => {
    expect(buildRestoreConfirmation(backup, { ...current, transactionCount: 0, deletedCount: 3 }).message)
      .toContain('本机现有 0 笔可见账单、5 个分类。本机另有 3 笔已删除记录。恢复会替换');
  });

  it('makes destructive local clearing explicit', () => {
    expect(buildClearConfirmation(current)).toEqual({
      title: '清空本机账本？',
      message:
        '本机现有 8 笔可见账单、5 个分类。账单、历史记录、自定义分类和语音批次将永久删除。当前没有云备份，建议先导出 JSON 备份。',
    });
  });

  it('hides technical exceptions while preserving backup validation guidance', () => {
    expect(formatDataSafetyError(new Error('备份校验失败，文件可能已损坏'))).toBe(
      '备份校验失败，文件可能已损坏。当前账本没有被修改。',
    );
    expect(formatDataSafetyError(new Error('disk I/O error (code 10)'))).toBe(
      '数据操作失败，当前账本没有被修改。请确认存储空间充足后重试。',
    );
  });

  it('formats missing and valid last-export timestamps', () => {
    expect(formatLastExportAt(null)).toBe('暂无记录');
    expect(formatLastExportAt('bad date')).toBe('暂无记录');
    expect(
      formatLastExportAt('2026-11-05T08:00:00.000Z', new Date('2026-11-05T10:00:00.000Z')),
    ).toBe('今天 16:00');
  });

  it('counts only visible entries and reports their actual date range', () => {
    const row = { id: 'a', amountMinor: 100, type: 'expense' as const, currency: 'CNY' as const,
      categoryId: 'food', subcategoryId: null, note: '', source: 'manual' as const,
      voiceBatchId: null, voiceEntryIndex: null, createdAt: backup.exportedAt, updatedAt: backup.exportedAt,
      occurredAt: '2026-10-31T16:00:00Z', deletedAt: null };
    const message = describeBackup({ ...backup, counts: { ...backup.counts, transactions: 2 },
      data: { ...backup.data, transactions: [row, { ...row, id: 'b', occurredAt: '2025-01-01T00:00:00Z', deletedAt: backup.exportedAt }] } });
    expect(message).toContain('1 笔可见账单');
    expect(message).toContain('2026-11-01 至 2026-11-01');
    expect(message).toContain('1 笔已删除记录');
  });
});
