import { describe, expect, it } from 'vitest';
import { inspectVoiceEvidence } from './voice-evidence';

describe('voice evidence', () => {
  it.each([
    ['十二元五角六分', 1256], ['饮料5毛', 50], ['咖啡二十块五', 2050],
    ['午餐 1,200.36 元', 120036], ['昨天12点地铁二号线五元', 500],
    ['不是十二，是二十', 2000], ['买了两杯共十五元', 1500],
    ['上午9:12零食十八', 1800], ['周一看了一场电影6块五', 650],
    ['原价36元，优惠了5元，实付31元', 3100],
  ] as const)('matches %s', (transcript, amountMinor) => {
    expect(inspectVoiceEvidence(transcript, [{ type: 'expense', amountMinor }])).toEqual({
      overflow: false, extra: false, rows: [{ checkAmount: false, checkType: false }],
    });
  });
  it('never treats a total as another independent transaction', () => {
    const entries = [1000, 2000].map(amountMinor => ({ amountMinor, type: 'expense' as const }));
    const result = inspectVoiceEvidence('早餐十元，午饭二十元，一共三十元', entries);
    expect(result.extra).toBe(false);
    expect(result.rows.every(row => !row.checkAmount)).toBe(true);
    expect(inspectVoiceEvidence('早餐十元，午饭二十元', entries.reverse()).rows.every(row => row.checkAmount)).toBe(true);
  });
  it('does not accept a reversed transfer direction', () => {
    expect(inspectVoiceEvidence('收到退款五十元', [{ amountMinor: 5000, type: 'expense' }]).rows[0]?.checkType).toBe(true);
  });
});
