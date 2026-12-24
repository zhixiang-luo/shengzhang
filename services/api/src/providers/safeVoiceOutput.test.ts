import { expect, it } from 'vitest';
import { safeVoiceOutput } from './safeVoiceOutput.js';

it('turns unsupported amounts into repairable missing fields for both clients', () => {
  const result = safeVoiceOutput({ transcript: '早餐十二元，地铁三元', entries: [
    { type: 'expense', amountMinor: 12000 }, { type: 'expense', amountMinor: 300 },
  ], unresolvedFields: [] });
  expect(result?.entries.map(r => r.amountMinor)).toEqual([undefined, 300]);
  expect(result?.unresolvedFields).toContain('entries[0].amountConflict');
});
it('does not return an ambiguous direction to old clients that would create an expense', () => {
  const result = { transcript: '收到工资三千元', entries: [{ type: 'expense' as const, amountMinor: 300000 }], unresolvedFields: [] };
  expect(safeVoiceOutput(result)).toBeNull();
  expect(safeVoiceOutput(result, true)?.entries[0]?.type).toBeUndefined();
});
it('rejects truncated multi-transaction results', () => {
  const result = { transcript: '早餐1元，晚饭2元，水果3元，咖啡4元，打车5元，晚饭6元',
    entries: [1,2,3,4,5].map(n => ({ type: 'expense' as const, amountMinor: n * 100 })), unresolvedFields: [] };
  expect(safeVoiceOutput(result, true)).toBeNull();
});
