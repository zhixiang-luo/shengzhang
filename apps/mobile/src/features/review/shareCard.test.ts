import { describe, expect, it } from 'vitest';

import {
  buildReviewSharePreview,
  buildReviewShareFileName,
} from './shareCard';

describe('review share card presentation', () => {
  it('formats privacy-safe copy without local ledger details', () => {
    const preview = buildReviewSharePreview({
      month: '2026-10',
      headline: '这个月，我记下了 4 笔账。',
      topCategoryShareBand: '75%–100%',
      trend: 'up',
      trendLabel: '支出比上月多一些',
      voiceTransactionCount: 2,
      cta: '我也来记一句',
    });

    expect(preview).toEqual({
      monthLabel: '2026年10月',
      headline: '这个月，我记下了 4 笔账。',
      categoryLine: '最大一类支出占 75%–100%',
      trendLine: '↗ 支出比上月多一些',
      voiceLine: '其中 2 笔来自语音',
      cta: '我也来记一句',
    });
    expect(JSON.stringify(preview)).not.toContain('餐饮');
    expect(JSON.stringify(preview)).not.toContain('2026-10-12');
  });

  it('omits the voice line when there were no voice entries', () => {
    const preview = buildReviewSharePreview({
      month: '2026-10',
      headline: '这个月，我记下了 1 笔账。',
      topCategoryShareBand: null,
      trend: 'no_baseline',
      trendLabel: '上月没有支出可供比较',
      voiceTransactionCount: 0,
      cta: '我也来记一句',
    });

    expect(preview.voiceLine).toBeNull();
    expect(preview.categoryLine).toBe('这个月没有支出');
    expect(preview.trendLine).toBe('→ 上月没有支出可供比较');
  });

  it('builds a stable PNG file name from the month', () => {
    expect(buildReviewShareFileName('2026-10')).toBe('shengzhang-review-2026-10.png');
    expect(() => buildReviewShareFileName('../private')).toThrow('月份格式不正确');
  });
});
