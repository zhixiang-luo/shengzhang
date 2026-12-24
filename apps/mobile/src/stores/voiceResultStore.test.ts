import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import type { AppDatabase } from '../db/schema-types';
import { UNDO_MS, useVoiceResultStore, type VoiceResult } from './voiceResultStore';

const mocks = vi.hoisted(() => ({ save: vi.fn(), undo: vi.fn(), track: vi.fn(), refresh: vi.fn() }));
vi.mock('../db/transactionRepository', () => ({ createVoiceBatch: mocks.save, softDeleteVoiceBatch: mocks.undo }));
vi.mock('../services/analytics', () => ({ trackAnalyticsEvent: mocks.track }));
vi.mock('../services/useForegroundRefresh', () => ({ refreshAfterVoiceWrite: mocks.refresh }));

const db = {} as AppDatabase;
const batch: VoiceResult = { requestId: 'voice', transcript: '合成测试', entries: [
  { type: 'expense', amountMinor: 1200, categoryId: 'food', categoryName: '餐饮',
    subcategoryId: null, subcategoryName: null, note: '测试', occurredAt: '2026-12-01T00:00:00Z' },
] };
const timing = { released: 100, final: 300, parsed: 500 };
const state = useVoiceResultStore.getState;
let now = 525;
beforeEach(() => {
  now = 525;
  useVoiceResultStore.setState({ pending: null, receipt: null });
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  mocks.save.mockReturnValue({ inserted: true, transactionIds: ['one'] });
});
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });
it('commits once before rendering and counts only automatic saves on a monotonic clock', () => {
  mocks.refresh.mockImplementationOnce(() => { throw Error('read failed'); });
  state().setResult(batch, db, timing);
  state().setResult(batch, db, timing);
  state().retry('voice', db);
  expect(state().receipt?.status).toBe('saved');
  expect(mocks.save).toHaveBeenCalledOnce();
  now = 700;
  state().opened('voice'); state().opened('voice');
  expect(mocks.track.mock.calls).toEqual([
    ['voice_saved', { entryCount: 1 }], ['voice_auto_saved', { finalMs: 200, parsedMs: 400, durationMs: 425 }],
    ['voice_result_visible', { durationMs: 600 }],
  ]);
  now += UNDO_MS - 1;
  expect(state().undo('wrong', db)).toBe(false);
  expect(state().undo('voice', db)).toBe(true);
  expect(state().undo('voice', db)).toBe(false);
  expect(mocks.undo).toHaveBeenCalledExactlyOnceWith(db, 'voice', ['one']);
});
it('permits only the failed request to retry, without disguising wait time as automatic latency', () => {
  mocks.save.mockImplementationOnce(() => { throw Error('busy'); });
  state().setResult(batch, db, timing);
  expect(state().receipt?.status).toBe('failed');
  state().retry('other', db); state().retry('voice', db); state().opened('voice');
  expect(mocks.save).toHaveBeenCalledTimes(2);
  expect(mocks.track.mock.calls.map(call => call[0])).toEqual(['voice_failed','voice_saved']);
  now += UNDO_MS;
  expect(state().undo('voice', db)).toBe(false);
  expect(mocks.undo).not.toHaveBeenCalled();
});
it('ignores stale callbacks after abandon, and never undoes or counts a replay', () => {
  state().setPending(batch);
  state().finishPending('voice', null, db);
  state().finishPending('voice', batch, db);
  expect(mocks.save).not.toHaveBeenCalled();
  mocks.save.mockReturnValueOnce({ inserted: false, transactionIds: ['one'] });
  state().setPending(batch);
  state().finishPending('voice', batch, db);
  state().clear('other');
  expect(state().receipt?.status).toBe('existing');
  state().opened('voice');
  expect(state().undo('voice', db)).toBe(false);
  expect(mocks.track).not.toHaveBeenCalled();
});
