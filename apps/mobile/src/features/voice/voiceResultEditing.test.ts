import { describe, expect, it } from 'vitest';

import { attachSavedVoiceTransactionIds, voiceDateLabels } from './voiceResultEditing';

it('makes mixed days and prior years visible without cluttering same-day results', () => {
  const today = new Date(2026, 0, 2, 12);
  const current = { occurredAt: today.toISOString() };
  expect(voiceDateLabels([current], today)).toEqual(['']);
  expect(voiceDateLabels([current, { occurredAt: new Date(2026, 0, 1).toISOString() },
    { occurredAt: new Date(2025, 11, 31).toISOString() }], today))
    .toEqual(['今天', '1月1日', '2025年12月31日']);
});

const entries = [
  {
    type: 'expense' as const,
    amountMinor: 2500,
    categoryId: 'food',
    subcategoryId: 'lunch',
    occurredAt: '2026-11-05T04:00:00.000Z',
    note: '午饭',
    categoryName: '餐饮',
    subcategoryName: '午餐',
  },
  {
    type: 'expense' as const,
    amountMinor: 1800,
    categoryId: 'transport',
    subcategoryId: null,
    occurredAt: '2026-11-05T04:00:00.000Z',
    note: '打车',
    categoryName: '交通',
    subcategoryName: null,
  },
];

describe('attachSavedVoiceTransactionIds', () => {
  it('keeps each saved transaction aligned with its result row', () => {
    expect(attachSavedVoiceTransactionIds(entries, ['tx-1', 'tx-2'])).toEqual([
      { entry: entries[0], transactionId: 'tx-1' },
      { entry: entries[1], transactionId: 'tx-2' },
    ]);
  });

  it('rejects a partial save instead of opening the wrong transaction', () => {
    expect(() => attachSavedVoiceTransactionIds(entries, ['tx-1'])).toThrow(
      '语音结果与已保存账单数量不一致',
    );
  });
});
