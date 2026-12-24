import { describe, expect, it } from 'vitest';

import type { StoredAnalyticsEvent } from './event-store.js';
import { summarizeAnalytics } from './summary.js';

function event(
  name: StoredAnalyticsEvent['name'],
  installationHash: string,
  occurredAt: string,
  properties: StoredAnalyticsEvent['properties'] = {},
): StoredAnalyticsEvent {
  return {
    name,
    installationHash,
    occurredAt,
    receivedAt: occurredAt,
    properties,
  };
}

describe('summarizeAnalytics', () => {
  it('separates unique users from event frequency', () => {
    const summary = summarizeAnalytics([
      event('site_viewed', 'web-a', '2026-10-21T01:00:00.000Z'),
      event('site_viewed', 'web-b', '2026-10-21T01:00:00.000Z'),
      event('download_started', 'web-a', '2026-10-21T01:01:00.000Z'),
      event('app_opened', 'install-a', '2026-10-21T02:00:00.000Z'),
      event('app_opened', 'install-a', '2026-10-21T03:00:00.000Z'),
      event('voice_saved', 'install-a', '2026-10-21T03:01:00.000Z', { entryCount: 2 }),
      event('voice_saved', 'install-a', '2026-10-21T03:02:00.000Z', { entryCount: 1 }),
      event('manual_transaction_created', 'install-a', '2026-10-21T03:03:00.000Z'),
    ]);

    expect(summary.siteVisitors).toBe(2);
    expect(summary.downloadVisitors).toBe(1);
    expect(summary.downloadConversionRate).toBe(0.5);
    expect(summary.activeUsers).toBe(1);
    expect(summary.appOpens).toBe(2);
    expect(summary.appOpensPerActiveUser).toBe(2);
    expect(summary.voiceEntriesRecorded).toBe(3);
    expect(summary.totalEntriesCreated).toBe(4);
    expect(summary.activatedUsers).toBe(1);
    expect(summary.activationRate).toBe(1);
  });

  it('keeps background saves outside the active cohort without dropping their entries', () => {
    const time = '2026-10-21T02:00:00.000Z';
    const events = [
      event('app_opened', 'a', time),
      event('app_opened', 'b', time),
      event('app_opened', 'c', '2026-10-20T02:00:00.000Z'),
      event('manual_transaction_created', 'a', time),
      event('quick_capture_saved', 'c', time, { entryCount: 1 }),
      event('quick_capture_saved', 'c', time, { entryCount: 1 }),
    ];
    const summary = summarizeAnalytics(events, { fromDate: '2026-10-21' });
    expect(summary).toMatchObject({
      activatedUsers: 1, activationRate: 0.5, quickCaptureWithoutOpen: 1,
      averageEntriesPerActiveUser: 0.5, totalEntriesCreated: 3,
    });
    expect(summary.daily[0]?.recordedEntries).toBe(3);
    expect(summarizeAnalytics(events.slice(-1))).toMatchObject({
      activatedUsers: 0, activationRate: null, quickCaptureWithoutOpen: 1,
    });
  });

  it('counts successful quick captures as activation and ledger entries', () => {
    const summary = summarizeAnalytics([
      event('app_opened', 'install-a', '2026-10-21T02:00:00.000Z'),
      event('quick_capture_saved', 'install-a', '2026-10-21T02:01:00.000Z', {
        entryCount: 1,
      }),
      event('quick_capture_saved', 'install-a', '2026-10-21T02:02:00.000Z', {
        entryCount: 1,
      }),
    ]);

    expect(summary.activatedUsers).toBe(1);
    expect(summary.activationRate).toBe(1);
    expect(summary.quickCaptureSaved).toBe(2);
    expect(summary.quickCaptureEntriesRecorded).toBe(2);
    expect(summary.totalEntriesCreated).toBe(2);
    expect(summary.featureUsers.quickCapture).toBe(1);
    expect(summary.daily[0]).toMatchObject({
      quickCaptureSaved: 2,
      quickCaptureEntriesRecorded: 2,
    });
  });

  it('reports activation, retention, feature adoption, platform and failures', () => {
    const summary = summarizeAnalytics([
      event('app_opened', 'install-a', '2026-10-01T01:00:00.000Z', {
        platform: 'android',
        appVersion: '0.1.1',
      }),
      event('app_opened', 'install-a', '2026-10-02T01:00:00.000Z', {
        platform: 'android',
        appVersion: '0.1.1',
      }),
      event('app_backgrounded', 'install-a', '2026-10-02T01:10:00.000Z', {
        durationMs: 60_000,
      }),
      event('voice_started', 'install-a', '2026-10-02T01:01:00.000Z'),
      event('voice_completed', 'install-a', '2026-10-02T01:01:01.000Z', {
        entryCount: 2,
        durationMs: 1200,
      }),
      event('voice_saved', 'install-a', '2026-10-02T01:01:02.000Z', { entryCount: 2 }),
      event('voice_failed', 'install-a', '2026-10-02T01:02:00.000Z', {
        reason: 'timeout',
      }),
      event('voice_failed', 'install-a', '2026-10-02T01:03:00.000Z', {
        reason: 'save_failed',
        errorCode: 'database_busy',
      }),
      event('voice_failed', 'install-b', '2026-10-02T01:04:00.000Z', {
        reason: 'save_failed',
        errorCode: 'database_busy',
      }),
      event('app_opened', 'install-b', '2026-10-01T02:00:00.000Z', {
        platform: 'ios',
        appVersion: '0.1.1',
      }),
      event('manual_transaction_created', 'install-b', '2026-10-01T02:01:00.000Z'),
      event('stats_opened', 'install-b', '2026-10-01T02:02:00.000Z'),
      event('ledger_search_opened', 'install-b', '2026-10-01T02:03:00.000Z'),
      event('ledger_search_applied', 'install-b', '2026-10-01T02:03:05.000Z', {
        filterCount: 2,
      }),
      event('monthly_review_opened', 'install-b', '2026-10-01T02:04:00.000Z'),
      event('monthly_review_previewed', 'install-b', '2026-10-01T02:04:10.000Z'),
      event('monthly_review_share_opened', 'install-b', '2026-10-01T02:04:20.000Z'),
    ]);

    expect(summary.activeUsers).toBe(2);
    expect(summary.activatedUsers).toBe(2);
    expect(summary.d1Retention).toMatchObject({
      eligibleUsers: 2,
      retainedUsers: 1,
      rate: 0.5,
    });
    expect(summary.averageSessionSeconds).toBe(60);
    expect(summary.voiceLatencyP50Ms).toBe(1200);
    expect(summary.failureReasons).toEqual([
      { reason: 'save_failed', count: 2 },
      { reason: 'timeout', count: 1 },
    ]);
    expect(summary.failureCodes).toEqual([{ code: 'database_busy', count: 2 }]);
    expect(summary.featureUsers).toMatchObject({
      voice: 1,
      manual: 1,
      stats: 1,
      search: 1,
      review: 1,
    });
    expect(summary.searchOpened).toBe(1);
    expect(summary.searchApplied).toBe(1);
    expect(summary.monthlyReviewOpened).toBe(1);
    expect(summary.monthlyReviewPreviewed).toBe(1);
    expect(summary.monthlyReviewShareOpened).toBe(1);
    expect(summary.platforms).toEqual([
      { key: 'android', activeUsers: 1 },
      { key: 'ios', activeUsers: 1 },
    ]);
  });
});

it('separates old provider latency from release-to-commit and visible timing', () => {
  const day = '2026-12-01T00:00:00.000Z';
  const summary = summarizeAnalytics([
    event('voice_completed', 'a', day, { durationMs: 25 }),
    event('voice_saved', 'a', day, { entryCount: 2 }),
    event('voice_auto_saved', 'a', day, { durationMs: 508, finalMs: 134, parsedMs: 500 }),
    event('voice_result_visible', 'a', day, { durationMs: 799 }),
  ]);
  expect(summary.voiceLatencyP95Ms).toBe(25);
  expect(summary.voiceTiming).toMatchObject({
    final: { p95: 134 }, parsed: { p95: 500 }, committed: { samples: 1, p50: 508 }, visible: { p95: 799 },
  });
  expect(summary.voiceSaved).toBe(1);
});
