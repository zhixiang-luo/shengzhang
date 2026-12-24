import type { VoiceParseResponse } from '@shengzhang/contracts';
import { completeVoiceDraft } from '@shengzhang/domain';
import { describe, expect, it } from 'vitest';
import { confirmVoiceTypes, resolveVoiceDraftEntries } from './voiceMapping';

const roots = (['expense', 'income'] as const).map(type => ({
  id: type + '-other', name: '其他', type, parentId: null, icon: 'other', color: '#FFFFFF',
  isArchived: false, isPreset: true, createdAt: '', updatedAt: '', sortOrder: 1,
}));

function map(transcript: string, entries: VoiceParseResponse['entries']) {
  return resolveVoiceDraftEntries({ requestId: 'test', transcript, entries, unresolvedFields: [], latencyMs: 3 }, roots);
}
const expense = (amountMinor: number) => ({ type: 'expense' as const, amountMinor });

describe('automatic voice writes', () => {
  it.each([
    ['早餐十二元', 12000], ['坐了二号线', 200], ['下午四点打车', 400], ['买了三杯咖啡', 300],
    ['昨天12月5号地铁2号线', 500], ['昨天午餐 25', 25000], ['地铁二号线花五块', 200],
  ] as const)('holds unverified amount in %s', (text, cents) => {
    const rows = map(text, [expense(cents)]);
    expect(completeVoiceDraft(rows, {})).toMatchObject({ ok: false, reason: 'missing' });
    expect(completeVoiceDraft(rows, { 0: 500 }).ok).toBe(true);
  });
  it('holds a conflicting item without dropping other entries', () => {
    const rows = map('早餐十二元，地铁三元', [expense(12000), expense(300)]);
    expect(rows.map(r => r.amountMinor)).toEqual([null, 300]);
    expect(completeVoiceDraft(rows, {}).ok).toBe(false);
    expect(completeVoiceDraft(rows, { 0: 1200, 1: 999 })).toMatchObject({ ok: true, entries: [{ amountMinor: 1200 }, { amountMinor: 300 }] });
  });
  it.each([undefined, 'expense'] as const)('never treats salary as an implicit expense (%s)', type => {
    const rows = map('收到工资三千元', [{ type, amountMinor: 300000 }]);
    expect(completeVoiceDraft(rows, {}).ok).toBe(false);
  });
  it('requires the user to choose a valid direction and updates its category', () => {
    const rows = map('收到工资三千元', [{ amountMinor: 300000 }]);
    const fixed = confirmVoiceTypes(rows, { 0: 'income' }, roots);
    expect(completeVoiceDraft(fixed, {})).toMatchObject({ ok: true, entries: [
      { type: 'income', categoryId: 'income-other', amountMinor: 300000 },
    ] });
    expect(completeVoiceDraft(rows, {}).ok).toBe(false);
  });
  it('rejects a partial batch even when the server truncates to five', () => {
    expect(() => map('早餐十元，午餐二十元，晚餐三十元，打车四十元，电影五十元，买书六十元',
      [1000, 2000, 3000, 4000, 5000].map(expense))).toThrow(/5 笔/);
  });
  it('does not interrupt a supported mixed batch', () => {
    const rows = map('昨天坐二号线花三块五，收到工资三千元', [expense(350), { type: 'income', amountMinor: 300000 }]);
    expect(completeVoiceDraft(rows, {}).ok).toBe(true);
  });
});
