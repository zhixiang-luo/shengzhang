import { Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../app.js';

const url = '/v1/import/recognize';
const headers = ['日期', '', '收支类型', '金额'];
const ready = { status: 'ready', mapping: { date: 0, direction: 2, amount: 3 } };

function completion(result: unknown) {
  return Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] });
}

describe('import header recognition', () => {
  const upstream = vi.fn<typeof fetch>();
  beforeEach(() => {
    vi.stubEnv('DEEPSEEK_API_KEY', 'test-key');
    vi.stubEnv('DEEPSEEK_BASE_URL', 'https://example.test/v1');
    vi.stubEnv('VOICE_PROVIDER', 'mock');
    vi.stubGlobal('fetch', upstream.mockReset());
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it('sends only indexed headers and returns a validated zero-based mapping', async () => {
    upstream.mockResolvedValueOnce(completion(ready));
    const app = buildApp();
    try {
      const response = await app.inject({ method: 'POST', url, payload: { headers } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(ready);
      expect(response.headers['cache-control']).toBe('no-store');
      const [target, request] = upstream.mock.calls[0]!;
      expect(target).toBe('https://example.test/v1/chat/completions');
      const body = JSON.parse(String(request?.body));
      expect(JSON.parse(body.messages[1].content)).toEqual({ headers: [
        { index: 0, name: '日期' }, { index: 1, name: '' },
        { index: 2, name: '收支类型' }, { index: 3, name: '金额' },
      ] });
      expect(request?.signal).toBeInstanceOf(AbortSignal);
    } finally { await app.close(); }
  });

  it.each([
    { headers, rows: [['合成私密样本']] }, { headers: [] }, { headers: [' ', ''] },
    { headers: ['列'.repeat(81)] }, { headers: Array(65).fill('列') }, { headers: ['交易', ['流水']] },
    { headers: ['日期', '金额\n某行'] }, { headers: ['2026-11-19', '45.00', '样本'] },
    { headers: ['合成姓名', 'somebody@example.test', '备注'] },
  ])('rejects invalid header payloads before contacting the model', async (payload) => {
    const app = buildApp();
    try {
      const response = await app.inject({ method: 'POST', url, payload });
      expect(response.statusCode).toBe(400);
      expect(upstream).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it.each([
    { date: 0, amount: 4 }, { date: 0, amount: 0 }, { date: 0, amount: 1 }, { date: 0 },
    { date: -1, amount: 3 }, { date: 0, amount: 3.5 }, { date: 0, amount: 3, income: 2 },
    { date: 0, amount: 3, unexpected: 2 }, { amount: 3 },
  ])('rejects unusable model mapping %j', async (mapping) => {
    upstream.mockResolvedValueOnce(completion({ status: 'ready', mapping }));
    const app = buildApp();
    try {
      const response = await app.inject({ method: 'POST', url, payload: { headers } });
      expect(response.json()).toEqual({ status: 'recognition_failed' });
    } finally { await app.close(); }
  });

  it.each([
    { status: 'needs_confirmation', mapping: { date: 0, amount: 3 } },
    { status: 'ready', mapping: { date: 0, expense: 3 } },
    { status: 'not_a_ledger' },
  ])('preserves supported recognition result %j', async (result) => {
    upstream.mockResolvedValueOnce(completion(result));
    const app = buildApp();
    try {
      const response = await app.inject({ method: 'POST', url, payload: { headers } });
      expect(response.json()).toEqual(result);
    } finally { await app.close(); }
  });

  it('keeps private headers and upstream errors out of responses and logs', async () => {
    const marker = '合成隐私测试字段';
    let logs = '';
    const stream = new Writable({ write(chunk, _encoding, done) { logs += String(chunk); done(); } });
    upstream.mockRejectedValueOnce(new Error(marker));
    const app = buildApp({ logger: { level: 'info', stream } });
    try {
      const response = await app.inject({ method: 'POST', url, payload: { headers: [marker, '金额'] } });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({ status: 'recognition_failed' });
      expect(logs).not.toContain(marker);
    } finally { await app.close(); }
  });

  it('requires direction confirmation for a single amount even if the model declares it ready', async () => {
    const mapping = { date: 1, amount: 0 };
    upstream.mockResolvedValueOnce(completion({ status: 'ready', mapping }));
    const app = buildApp();
    try {
      const response = await app.inject({ method: 'POST', url, payload: { headers: ['交易金额', '交易日期'] } });
      expect(response.json()).toEqual({ status: 'needs_confirmation', mapping });
    } finally { await app.close(); }
  });

  it('requires confirmation when the chosen header name appears more than once', async () => {
    upstream.mockResolvedValueOnce(completion(ready));
    const app = buildApp();
    try {
      const response = await app.inject({ method: 'POST', url, payload: { headers: ['日期', '金额', '收支类型', '金额'] } });
      expect(response.json()).toEqual({ ...ready, status: 'needs_confirmation' });
    } finally { await app.close(); }
  });

  it('cancels slow upstream calls at the deadline', async () => {
    const app = buildApp();
    await app.ready();
    let signalStarted!: () => void;
    const started = new Promise<void>((resolve) => { signalStarted = resolve; });
    upstream.mockImplementation((_target, options) => new Promise((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      signalStarted();
    }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const response = app.inject({ method: 'POST', url, payload: { headers } }).then((value) => value);
      await started;
      await vi.advanceTimersByTimeAsync(10_000);
      expect((await response).statusCode).toBe(503);
    } finally { vi.useRealTimers(); await app.close(); }
  });

  it('hides malformed JSON snippets and declines oversized requests', async () => {
    const app = buildApp();
    try {
      for (const [status, payload] of [[400, '{"headers": [PRIVATE'], [413, 'A'.repeat(33 * 1024)]] as const) {
        const response = await app.inject({ method: 'POST', url, headers: { 'content-type': 'application/json' }, payload });
        expect(response.statusCode).toBe(status);
        expect(response.json()).toEqual({ status: 'recognition_failed' });
      }
      expect(upstream).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it('limits repeated provider calls from an IP', async () => {
    upstream.mockImplementation(async () => completion(ready));
    const app = buildApp();
    try {
      for (let attempt = 0; attempt < 6; attempt++) {
        const response = await app.inject({ method: 'POST', url, payload: { headers } });
        expect(response.statusCode).toBe(200);
      }
      const limited = await app.inject({ method: 'POST', url, payload: { headers } });
      expect(limited.statusCode).toBe(429);
      expect(limited.headers['retry-after']).toBeDefined();
      expect(upstream).toHaveBeenCalledTimes(6);
    } finally { await app.close(); }
  });
});
