import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useQuickCaptureAnalytics } from './useQuickCaptureAnalytics';

const boundary = vi.hoisted(() => ({
  listeners: new Set<() => void>(),
  cleanups: [] as (() => void)[],
  track: vi.fn(),
}));

vi.mock('react', () => ({
  useEffect: (effect: () => () => void) => {
    boundary.cleanups.push(effect());
  },
}));
vi.mock('@shengzhang/screen-capture', () => ({
  addScreenBillSavedListener: (listener: () => void) => {
    boundary.listeners.add(listener);
    return {
      remove: () => {
        boundary.listeners.delete(listener);
      },
    };
  },
}));
vi.mock('./analytics', () => ({
  trackAnalyticsEvent: boundary.track,
}));

beforeEach(() => {
  boundary.listeners.clear();
  boundary.cleanups = [];
  boundary.track.mockClear();
});

describe('quick capture analytics', () => {
  it('counts one successfully saved quick capture without sensitive properties', () => {
    useQuickCaptureAnalytics();

    for (const listener of boundary.listeners) listener();

    expect(boundary.track).toHaveBeenCalledExactlyOnceWith('quick_capture_saved', {
      entryCount: 1,
    });
  });

  it('removes the native listener when the root layout unmounts', () => {
    useQuickCaptureAnalytics();
    for (const cleanup of boundary.cleanups) cleanup();

    expect(boundary.listeners.size).toBe(0);
  });
});
