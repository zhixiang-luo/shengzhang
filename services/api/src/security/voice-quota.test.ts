import { describe, expect, it, vi } from 'vitest';

import { InMemoryDailyVoiceQuota } from './voice-quota.js';

describe('InMemoryDailyVoiceQuota', () => {
  it('starts a new counter at Shanghai midnight', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-17T15:59:59Z'));
      const quota = new InMemoryDailyVoiceQuota(1);
      expect(quota.consume('a')).toBe(true);
      expect(quota.consume('a')).toBe(false);
      vi.advanceTimersByTime(1000);
      expect(quota.consume('a')).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it('limits an installation', () => {
    const quota = new InMemoryDailyVoiceQuota(2);
    expect(quota.consume('install-a')).toBe(true);
    expect(quota.consume('install-a')).toBe(true);
    expect(quota.consume('install-a')).toBe(false);
    expect(quota.consume('install-b')).toBe(true);
  });
});
