import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRecordingTransport } from './recordingTransport';

class TestSocket {
  static OPEN = 1;
  static last: TestSocket;
  readyState = 1;
  onmessage?: (event: { data: string }) => void;
  onclose?: () => void;
  send = vi.fn();
  close = vi.fn();
  constructor() { TestSocket.last = this; }
  receive(type: string, text = '') { this.onmessage?.({ data: JSON.stringify({ type, text }) }); }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', TestSocket);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

async function setup() {
  const events = { partial: vi.fn(), final: vi.fn(), failed: vi.fn() };
  const transport = createRecordingTransport(Promise.resolve('offline'), events);
  await vi.advanceTimersByTimeAsync(0);
  return { events, transport, socket: TestSocket.last };
}

it('preserves a short phrase before ready, flushes in order and submits once', async () => {
  const { events, transport, socket } = await setup();
  const input = new Int16Array([123]);
  transport.push(input.buffer);
  input[0] = 456;
  transport.push(input.buffer);
  await vi.advanceTimersByTimeAsync(800);
  transport.release();
  transport.release();
  expect(socket.send).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(400);
  socket.receive('ready');
  socket.receive('ready');
  await vi.advanceTimersByTimeAsync(150);
  expect(socket.send.mock.calls.map(call => typeof call[0] === 'string' ? call[0] : new Int16Array(call[0])[0]))
    .toEqual([123, 456, '{"type":"stop"}']);
  socket.receive('final', 'fixture');
  socket.onclose?.();
  socket.receive('final', 'late');
  expect(events.final).toHaveBeenCalledExactlyOnceWith('fixture');
  expect(events.failed).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('does not replay buffered audio after cancellation', async () => {
  const { events, transport, socket } = await setup();
  transport.push(new ArrayBuffer(1234));
  transport.close();
  socket.receive('ready');
  socket.receive('final', 'late');
  expect(socket.send).not.toHaveBeenCalled();
  expect(events.final).not.toHaveBeenCalled();
  expect(events.failed).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['error', 'close', 'timeout', 'overflow', 'send'])('reports %s once and never commits partial text', async reason => {
  const { events, transport, socket } = await setup();
  if (reason === 'overflow') transport.push(new ArrayBuffer(192001));
  else if (reason === 'timeout') await vi.advanceTimersByTimeAsync(6000);
  else {
    socket.receive('ready');
    if (reason === 'send') socket.send.mockImplementationOnce(() => { throw new Error('closed'); });
    transport.push(new ArrayBuffer(16));
    transport.release();
    if (reason === 'error') socket.receive('error');
    else socket.onclose?.();
  }
  socket.receive('final', 'late');
  await vi.advanceTimersByTimeAsync(7000);
  expect(events.failed).toHaveBeenCalledOnce();
  expect(events.final).not.toHaveBeenCalled();
  expect(socket.close).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('stops waiting after final timeout, keeping partial text available for manual entry', async () => {
  const { events, transport, socket } = await setup();
  socket.receive('ready');
  socket.receive('partial', 'fixture');
  transport.release();
  await vi.advanceTimersByTimeAsync(6000);
  expect(events.partial).toHaveBeenCalledWith('fixture');
  expect(events.failed).toHaveBeenCalledOnce();
  expect(events.final).not.toHaveBeenCalled();
});
