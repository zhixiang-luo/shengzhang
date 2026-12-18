import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';

import { TranscriptAttempts } from './transcript-attempts.js';
import { InMemoryDailyVoiceQuota } from './voice-quota.js';

const input = {
  installationId: 'test', operationId: randomUUID(), timezone: 'Asia/Shanghai',
  transcript: 'test', categories: [],
};
const result = { transcript: 'test', entries: [{ amountMinor: 100 }], unresolvedFields: [] };

function fixture() {
  const parseTranscript = vi.fn(async () => result);
  const attempts = new TranscriptAttempts(new InMemoryDailyVoiceQuota(1), {
    parseTranscript, parse: vi.fn(), transcribe: vi.fn(),
  });
  return { attempts, parseTranscript };
}

afterEach(() => { vi.useRealTimers(); });

it('shares in-flight work and keeps the same batch ID on a lost response retry', async () => {
  const { attempts, parseTranscript } = fixture();
  const first = attempts.start(input);
  expect(first).not.toBeNull();
  expect(attempts.start(input)).toBe(first);
  const saved = await first;
  expect(parseTranscript).toHaveBeenCalledOnce();
  expect(attempts.start({ ...input, transcript: 'changed' })).toBeNull();
  expect(attempts.start({ ...input, operationId: randomUUID() })).toBeNull();
  expect(await attempts.start(input)).toEqual(saved);
  expect(attempts.start(input)).toBeNull();
  expect(parseTranscript).toHaveBeenCalledTimes(2);
});

it('permits only one matching retry after a provider failure', async () => {
  const { attempts, parseTranscript } = fixture();
  parseTranscript.mockRejectedValueOnce(new Error('offline'));
  await expect(attempts.start(input)).rejects.toThrow('offline');
  expect((await attempts.start(input))?.result).toEqual(result);
  expect(attempts.start(input)).toBeNull();
});

it('expires the retry and does not merge successful legacy requests', async () => {
  vi.useFakeTimers();
  const { attempts } = fixture();
  await attempts.start(input);
  vi.advanceTimersByTime(60_000);
  expect(attempts.start(input)).toBeNull();
  const legacy = fixture().attempts;
  const old = { ...input, operationId: undefined };
  await legacy.start(old);
  expect(legacy.start(old)).toBeNull();
});
