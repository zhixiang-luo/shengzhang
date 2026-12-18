import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachVoiceStreamServer } from './voiceStream.js';

const mock = vi.hoisted(() => ({ upstream: null as Socket | null }));
vi.mock('ws', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    WebSocketServer: EventEmitter,
    default: class {
      static OPEN = 1;
      static CONNECTING = 0;
      constructor() { return (mock.upstream = new Socket()); }
    },
  };
});

class Socket extends EventEmitter {
  readyState = 0;
  send = vi.fn((_frame: string | Buffer) => {
    if (this.readyState !== 1) throw new Error('not connected');
  });
  close = vi.fn(() => { this.readyState = 3; });
  open() { this.readyState = 1; this.emit('open'); }
}

function recognition(text: string, final = false) {
  const payload = Buffer.from(JSON.stringify({ result: { text, utterances: [{ definite: true }] } }));
  const header = Buffer.alloc(12);
  header.set([0x11, final ? 0x93 : 0x91, 0x10, 0]);
  header.writeInt32BE(final ? -2 : 1, 4);
  header.writeUInt32BE(payload.length, 8);
  return Buffer.concat([header, payload]);
}

function capture() {
  const phone = new Socket();
  phone.open();
  const server = attachVoiceStreamServer(createServer(), {
    maxStreamMs: 32_000, maxStreamBytes: 960_000, logger: { error: vi.fn() },
  } as unknown as Parameters<typeof attachVoiceStreamServer>[1]);
  server.emit('connection', phone, { url: '/' });
  const upstream = mock.upstream!;
  return { phone, upstream, stop: () => phone.emit('message', Buffer.from('{"type":"stop"}'), false) };
}

describe('gateway recording lifetime', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it.each(['close', 'error'])('abandons a connecting session on client %s', event => {
    const { phone, upstream, stop } = capture();
    phone.emit('message', Buffer.alloc(6400), true);
    phone.emit(event);
    phone.emit('close');
    upstream.emit('error', new Error('cancelled'));
    upstream.emit('open');
    stop();
    expect(upstream.send).not.toHaveBeenCalled();
    expect(upstream.close).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not flush buffered audio on disconnect after ready', () => {
    const { phone, upstream } = capture();
    upstream.open();
    phone.emit('message', Buffer.alloc(512), true);
    phone.emit('close');
    expect(upstream.send).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('only sends a single final frame for an explicit release', () => {
    const { phone, upstream, stop } = capture();
    upstream.open();
    stop();
    stop();
    expect(upstream.send).toHaveBeenCalledTimes(2);
    expect((upstream.send.mock.calls[1]![0] as Buffer)[1]).toBe(0x22);
    upstream.emit('message', recognition('', true));
    expect(phone.send).toHaveBeenLastCalledWith(JSON.stringify({ type: 'final', text: '' }));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits for the final packet including the last amount even after a long hold', () => {
    const { phone, upstream, stop } = capture();
    vi.advanceTimersByTime(3500);
    upstream.open();
    vi.advanceTimersByTime(30_000);
    stop();
    upstream.emit('message', recognition('午饭'));
    vi.advanceTimersByTime(2400);
    expect(phone.send).toHaveBeenLastCalledWith(JSON.stringify({ type: 'partial', text: '午饭' }));
    upstream.emit('message', recognition('午饭二十', true));
    expect(phone.send).toHaveBeenLastCalledWith(JSON.stringify({ type: 'final', text: '午饭二十' }));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('takes a positive-sequence 0x93 after stop, including the last amount, only once', () => {
    const { phone, upstream, stop } = capture();
    upstream.open();
    const partial = recognition('测试');
    partial.writeInt32BE(12, 4);
    upstream.emit('message', partial);
    stop();
    const last = recognition('测试23', true);
    last.writeInt32BE(13, 4);
    upstream.emit('message', last);
    upstream.emit('message', last);
    upstream.emit('close', 1000);
    expect(phone.send.mock.calls.map(([message]) => JSON.parse(String(message)))).toEqual([
      { type: 'ready' }, { type: 'partial', text: '测试' }, { type: 'final', text: '测试23' },
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('refuses a positive-sequence final before the client stops', () => {
    const { phone, upstream } = capture();
    upstream.open();
    const last = recognition('测试', true);
    last.writeInt32BE(13, 4);
    upstream.emit('message', last);
    expect(phone.send).toHaveBeenLastCalledWith(expect.stringContaining('VOLCANO_INCOMPLETE'));
    expect(phone.send).not.toHaveBeenCalledWith(expect.stringContaining('"type":"final"'));
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['timeout', 'normal-close', 'empty-final'])('never promotes partial text on %s', reason => {
    const { phone, upstream, stop } = capture();
    upstream.open();
    stop();
    upstream.emit('message', recognition('午饭'));
    if (reason === 'normal-close') upstream.emit('close', 1000);
    if (reason === 'empty-final') upstream.emit('message', recognition('', true));
    vi.advanceTimersByTime(3000);
    expect(phone.send).toHaveBeenLastCalledWith(expect.stringContaining('"type":"error"'));
    expect(phone.send).not.toHaveBeenCalledWith(expect.stringContaining('"type":"final"'));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not leave timers or send audio if stop arrives before ready', () => {
    const { stop, upstream } = capture();
    stop();
    expect(upstream.send).not.toHaveBeenCalled();
    expect(upstream.close).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['provider', 'disconnect'])('does not turn a %s failure into a silent cancellation', reason => {
    const { phone, upstream, stop } = capture();
    upstream.open();
    stop();
    if (reason === 'disconnect') upstream.emit('close', 1006);
    else upstream.emit('message', Buffer.from([0x11, 0xf0, 0, 0, 1, 2, 3, 4, 0, 0, 0, 0]));
    expect(phone.send).toHaveBeenLastCalledWith(expect.stringContaining('"type":"error"'));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('contains synchronous send errors and releases in-flight resources', () => {
    const { phone, upstream } = capture();
    upstream.open();
    upstream.send.mockImplementationOnce(() => { throw new Error('closed'); });
    phone.emit('message', Buffer.alloc(6400), true);
    expect(phone.send).toHaveBeenLastCalledWith(expect.stringContaining('VOLCANO_CONNECTION_FAILED'));
    expect(vi.getTimerCount()).toBe(0);
  });
});
