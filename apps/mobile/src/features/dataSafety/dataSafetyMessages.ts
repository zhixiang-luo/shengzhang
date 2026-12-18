import type { BackupDocumentV1 } from '@shengzhang/domain';
import type { LedgerPreview } from '../../db/dataSafetyRepository';

const SHANGHAI_TIME_ZONE = 'Asia/Shanghai';

function shanghaiParts(value: string | Date) {
  const date = value instanceof Date ? value : new Date(value);
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: SHANGHAI_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    time: `${get('hour')}:${get('minute')}`,
  };
}

export function formatLastExportAt(value: string | null, now = new Date()): string {
  if (!value || !Number.isFinite(Date.parse(value))) return '暂无记录';
  const exported = shanghaiParts(value);
  const today = shanghaiParts(now).date;
  return exported.date === today ? `今天 ${exported.time}` : `${exported.date} ${exported.time}`;
}

export function describeBackup(backup: BackupDocumentV1) {
  const exported = shanghaiParts(backup.exportedAt);
  let deleted = 0;
  let first = Infinity;
  let last = -Infinity;
  for (const row of backup.data.transactions) {
    if (row.deletedAt !== null) { deleted++; continue; }
    const time = Date.parse(row.occurredAt);
    first = Math.min(first, time);
    last = Math.max(last, time);
  }
  const period = first <= last
    ? `账单日期为 ${shanghaiParts(new Date(first)).date} 至 ${shanghaiParts(new Date(last)).date}（北京时间）。`
    : '';
  const history = deleted ? `另含 ${deleted} 笔已删除记录，恢复后不显示。` : '';
  return `备份包含 ${backup.counts.transactions - deleted} 笔可见账单、${backup.counts.categories} 个分类，导出于 ${exported.date} ${exported.time}。${period}${history}`;
}

function describeCurrentLedger(current: LedgerPreview) {
  const { transactionCount, categoryCount, firstDay, lastDay, deletedCount } = current;
  const range = firstDay && lastDay ? `本机账单日期为 ${firstDay} 至 ${lastDay}（北京时间）。` : '';
  const history = deletedCount ? `本机另有 ${deletedCount} 笔已删除记录。` : '';
  return `本机现有 ${transactionCount} 笔可见账单、${categoryCount} 个分类。${range}${history}`;
}

export function buildRestoreConfirmation(backup: BackupDocumentV1, current: LedgerPreview) {
  const source = describeBackup(backup);
  const consequence = describeCurrentLedger(current) + '恢复会替换本机账本、分类和历史记录，无法撤销。';
  return {
    title: '恢复这份备份？',
    message: `${source}\n\n${consequence}`,
  };
}

export function buildClearConfirmation(current: LedgerPreview) {
  return {
    title: '清空本机账本？',
    message: describeCurrentLedger(current) + '账单、历史记录、自定义分类和语音批次将永久删除。当前没有云备份，建议先导出 JSON 备份。',
  };
}

export function formatDataSafetyError(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  const validationMessages = [
    '这不是声账备份文件',
    '备份版本不受支持',
    '备份文件不是有效的 JSON',
    '备份文件格式不正确',
    '备份校验失败',
    '备份缺少',
    '备份中有重复',
    '账单数量与备份内容不一致',
    '分类数量与备份内容不一致',
    '语音批次数量与备份内容不一致',
    '账单引用了不存在',
    '分类引用了不存在',
    '分类类型不正确',
    '账单类型不正确',
    '账单金额不正确',
  ];
  if (validationMessages.some((known) => message.startsWith(known))) {
    return `${message}。当前账本没有被修改。`;
  }
  return '数据操作失败，当前账本没有被修改。请确认存储空间充足后重试。';
}
