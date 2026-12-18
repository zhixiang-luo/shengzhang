import type { ResolvedVoiceEntry } from '@shengzhang/domain';
import { localDateKey } from '../../utils/date';

export function voiceDateLabels(entries: readonly { occurredAt: string }[], today = new Date()): string[] {
  const keys = entries.map(entry => localDateKey(entry.occurredAt));
  const now = localDateKey(today);
  const mixed = new Set(keys).size > 1;
  return keys.map(key => {
    if (key === now) return mixed ? '今天' : '';
    const [year, month, day] = key.split('-');
    const prefix = year === String(today.getFullYear()) ? '' : year + '年';
    return prefix + Number(month) + '月' + Number(day) + '日';
  });
}

export interface SavedVoiceEntry {
  entry: ResolvedVoiceEntry;
  transactionId: string;
}

export function attachSavedVoiceTransactionIds(
  entries: ResolvedVoiceEntry[],
  transactionIds: string[],
): SavedVoiceEntry[] {
  if (entries.length !== transactionIds.length) {
    throw new Error('语音结果与已保存账单数量不一致');
  }
  return entries.map((entry, index) => ({
    entry,
    transactionId: transactionIds[index],
  }));
}
