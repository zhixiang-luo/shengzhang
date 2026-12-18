// Observations of the current implementation, not approval of failure behaviour.
// Run only with vitest.audit.mjs, which supplies local fakes.
import { EventEmitter } from 'node:events';
import FakeSocket, { WebSocketServer, log } from './doubles.mjs';
import { useVoiceCapture } from '../../../apps/mobile/src/features/voice/useVoiceCapture.ts';
import { attachVoiceStreamServer } from '../../../services/api/src/voiceStream.ts';
import { summarizeAnalytics } from '../../../services/api/src/analytics/summary.ts';
import { DeepSeekStructuredParser } from '../../../services/api/src/providers/deepseek-llm.ts';
import { voiceRoutes } from '../../../services/api/src/routes/voice.ts';
import { InMemoryDailyVoiceQuota } from '../../../services/api/src/security/voice-quota.ts';
import { VoiceAccessGuard, InMemoryFixedWindowRateLimiter } from '../../../services/api/src/security/rate-limit.ts';
import Fastify from '../../../services/api/node_modules/fastify/fastify.js';

beforeEach(() => {
  log.length = 0;
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('fetch', () => { throw new Error('Offline only'); });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

async function begin() {
  const capture = useVoiceCapture();
  const starting = capture.startHold();
  await vi.advanceTimersByTimeAsync(0);
  const socket = FakeSocket.latest;
  socket.open();
  socket.receive('ready');
  await starting;
  expect(log).toContain('mic:start');
  await vi.advanceTimersByTimeAsync(1000);
  return { capture, socket };
}
it('compares a normal release with an explicit cancellation', async () => {
  for (const cancel of [false, true]) {
    log.length = 0;
    const { capture, socket } = await begin();
    capture.endHold(cancel);
    await vi.advanceTimersByTimeAsync(180);
    socket.receive('final', '午餐二十');
    await vi.advanceTimersByTimeAsync(0);
    expect(log.includes('result:ready')).toBe(!cancel);
    console.log(cancel ? 'cancel' : 'normal', log.join(' → '));
  }
});
it('observes cancellation intent at the recording limit', async () => {
  const { capture, socket } = await begin();
  capture.setGestureMode('cancel');
  await vi.advanceTimersByTimeAsync(29200);
  socket.receive('final', '午餐二十');
  await vi.advanceTimersByTimeAsync(0);
  expect(log).not.toContain('parse');
  expect(log).not.toContain('result:ready');
  console.log('at limit, finger in cancel zone', log.join(' → '));
});
it('passes two correct dates through the real parser with a local model reply', async () => {
  vi.setSystemTime(new Date('2026-12-17T04:00:00.000Z'));
  const entries = [
    { type: 'expense', amountMinor: 2000, occurredAt: '2026-12-16T04:00:00.000Z' },
    { type: 'expense', amountMinor: 1000, occurredAt: '2026-12-01T04:00:00.000Z' },
  ];
  vi.stubGlobal('fetch', async () => ({ ok: true, json: async () =>
    ({ choices: [{ message: { content: JSON.stringify({ entries }) } }] }) }));
  const parser = new DeepSeekStructuredParser('offline', 'https://example.invalid', 'fixture');
  const parsed = await parser.parse({
    transcript: '昨天午餐二十，十二月一号打车十元', timezone: 'Asia/Shanghai', categories: [],
  });
  expect(parsed.entries.map(e=>e.amountMinor)).toEqual([2000, 1000]);
  expect(parsed.entries.map(e => e.occurredAt)).toEqual(entries.map(e => e.occurredAt));
  console.log('parser dates', entries.map(e=>e.occurredAt).join(','), '→', parsed.entries.map(e=>e.occurredAt).join(','));
});
it('observes a stream error after release without a partial', async () => {
  const { capture, socket } = await begin();
  capture.endHold(false);
  await vi.advanceTimersByTimeAsync(180);
  socket.receive('error');
  await vi.advanceTimersByTimeAsync(0);
  expect(log).toContain('voice_failed:connection');
  expect(log).not.toContain('parse');
  console.log('stream error', log.join(' → '));
});
it('observes a release before the server is ready', async () => {
  const capture = useVoiceCapture();
  const hold = capture.startHold();
  await vi.advanceTimersByTimeAsync(800);
  capture.endHold(false);
  await vi.advanceTimersByTimeAsync(400);
  FakeSocket.latest.open();
  FakeSocket.latest.receive('ready');
  await hold;
  await vi.advanceTimersByTimeAsync(180);
  FakeSocket.latest.receive('final', '午餐二十');
  await vi.advanceTimersByTimeAsync(0);
  expect(log.filter(item => item === 'result:ready')).toHaveLength(1);
  console.log('release 800 ms, ready 1200 ms', log.join(' → '));
});
it('checks the gateway lifecycle with two in-memory event emitters', async () => {
  const hub = attachVoiceStreamServer(new EventEmitter(), { maxStreamMs: 32000 });
  expect(hub).toBeInstanceOf(WebSocketServer);
  const phone = new FakeSocket();
  phone.open();
  hub.emit('connection', phone, { url: '/' });
  let result = 'no exception';
  try { phone.emit('close'); } catch (e) { result = e.message; }
  expect(result).toBe('no exception');
  console.log('early close', result);
  vi.clearAllTimers();
});
it('compares failed request and retry using one synthetic quota slot', async () => {
  vi.useRealTimers();
  const app = Fastify({ logger: false });
  try {
    await app.register(voiceRoutes, {
      quota: new InMemoryDailyVoiceQuota(1),
      accessGuard: { consume: () => ({ allowed: true }) },
      provider: { parseTranscript: async () => { throw new Error('synthetic provider failure'); } },
    });
    const call = () => app.inject({ method: 'POST', url: '/v1/voice/parse-transcript',
      payload: { installationId: 'test', transcript: 'synthetic', categories: [] } });
    const first = await call();
    const second = await call();
    const third = await call();
    expect([first.statusCode, second.statusCode, third.statusCode]).toEqual([503, 503, 429]);
    console.log('failed then retry', first.statusCode, second.statusCode, second.json().error?.code);
  } finally { await app.close(); }
});
it('compares the two request stages with the documented default guard values', () => {
  const guard = new VoiceAccessGuard(new InMemoryFixedWindowRateLimiter(), {
    ipMinuteLimit: 30, ipDailyLimit: 600, globalMinuteLimit: 120, globalDailyLimit: 5000 });
  const now = Date.now();
  const calls = Array.from({length:16}, () => [guard.consume('test', now), guard.consume('test', now)]);
  console.log('one shared IP, successful pairs', calls.filter(pair=>pair.every(d=>d.allowed)).length,
    'pair 16 first decision', calls.at(-1)[0].reason);
});
it('compares app opens and saves using synthetic product events', () => {
  const occurredAt = '2026-12-17T02:00:00.000Z';
  const event = (name, installationHash) => ({ name, installationHash, occurredAt, receivedAt: occurredAt, properties: { entryCount: 1 } });
  const { activeUsers, activatedUsers, activationRate } = summarizeAnalytics([
    event('app_opened', 'a'), event('manual_transaction_created', 'a'), event('quick_capture_saved', 'b'),
  ]);
  expect([activeUsers, activatedUsers, activationRate]).toEqual([1, 1, 1]);
  console.log('opens, savers, rate', activeUsers, activatedUsers, activationRate);
});
