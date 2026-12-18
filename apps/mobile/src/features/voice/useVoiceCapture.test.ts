import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useVoiceCapture } from './useVoiceCapture';
import { VoiceParseError } from './voiceRecovery';

const audio = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn(), phase: vi.fn() }));
const lifecycle = vi.hoisted(() => ({ listen: vi.fn((_name: string, _handler: (state: string) => void) => ({ remove: vi.fn() })) }));
const parse = vi.hoisted(() => ({ call: vi.fn(), save: vi.fn(), track: vi.fn(), recovery: vi.fn() }));
vi.mock('react', () => ({
  useRef: (current: unknown) => ({ current }),
  useCallback: (fn: unknown) => fn,
  useEffect: (setup: () => unknown) => setup(),
  useState: (initial: unknown) => [typeof initial === 'function' ? initial() : initial,
    initial === 'idle' ? audio.phase : initial === null ? parse.recovery : vi.fn()],
}));
vi.mock('react-native', () => ({ AppState: { addEventListener: lifecycle.listen }, Animated: { Value: class { setValue() {} } } }));
vi.mock('expo-audio', () => ({
  getRecordingPermissionsAsync: async () => ({ status: 'granted', granted: true }),
  useAudioStream: () => ({ stream: audio }),
}));
vi.mock('../../db/DatabaseProvider', () => ({ useDatabase: () => ({}) }));
vi.mock('../../db/categoryRepository', () => ({
  listCategories: () => [{ id: 'expense-other', type: 'expense', name: '其他', parentId: null }],
}));
vi.mock('../../services/analytics', () => ({ trackAnalyticsEvent: parse.track }));
vi.mock('../../services/voiceApi', () => ({
  getVoiceStreamUrl: async () => 'ws://test',
  createVoiceOperationId: () => 'synthetic-operation',
  parseVoiceTranscript: parse.call,
}));
vi.mock('../../stores/voiceResultStore', () => ({
  useVoiceResultStore: { getState: () => ({ setResult: parse.save }) },
}));

class TestSocket {
  static OPEN = 1;
  readyState = 1;
  send = vi.fn();
  static latest: TestSocket;
  close = vi.fn();
  onmessage?: (event: { data: string }) => void;
  onerror?: () => void;
  constructor() { TestSocket.latest = this; }
  ready() { this.onmessage?.({ data: JSON.stringify({ type: 'ready' }) }); }
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', TestSocket);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

async function releaseAndParse(capture: ReturnType<typeof useVoiceCapture>) {
  await capture.startHold();
  await vi.advanceTimersByTimeAsync(800);
  capture.endHold(false);
  await vi.advanceTimersByTimeAsync(400);
  const socket = TestSocket.latest;
  socket.ready();
  await vi.advanceTimersByTimeAsync(160);
  socket.onmessage?.({ data: JSON.stringify({ type: 'final', text: '午餐二十' }) });
  await vi.advanceTimersByTimeAsync(0);
  expect(parse.call).toHaveBeenCalledOnce();
  return capture;
}

it.each(['dismiss', 'background', 'timeout'])('ignores a delayed model result after %s even when fetch ignores abort', async mode => {
  let complete!: (response: unknown) => void;
  parse.call.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  const capture = await releaseAndParse(useVoiceCapture());
  if (mode === 'dismiss') capture.dismissOverlay();
  else if (mode === 'background') lifecycle.listen.mock.calls[0][1]('background');
  else await vi.advanceTimersByTimeAsync(14_000);
  expect(parse.call.mock.calls[0][2].aborted).toBe(true);
  complete({ requestId: 'late', transcript: '午餐二十', entries: [{ amountMinor: 2000 }] });
  await vi.advanceTimersByTimeAsync(0);
  expect(parse.save).not.toHaveBeenCalled();
  expect(audio.phase).toHaveBeenLastCalledWith(mode === 'timeout' ? 'error' : 'idle');
  if (mode === 'timeout') expect(parse.recovery).toHaveBeenCalledWith({ kind: 'reparse', transcript: '午餐二十' });
});

it('offers manual entry with the retained transcript on personal quota exhaustion', async () => {
  parse.call.mockRejectedValueOnce(new VoiceParseError('VOICE_RATE_LIMITED'));
  await releaseAndParse(useVoiceCapture());
  expect(parse.recovery).toHaveBeenCalledWith({ kind: 'manual', transcript: '午餐二十' });
  expect(parse.save).not.toHaveBeenCalled();
});

it.each(['cancel', 'manual'] as const)('does not submit in the %s zone at the limit', async mode => {
  const capture = useVoiceCapture();
  const hold = capture.startHold();
  await vi.advanceTimersByTimeAsync(0);
  const socket = TestSocket.latest;
  socket.ready();
  await hold;
  await vi.advanceTimersByTimeAsync(29_900);
  capture.setGestureMode(mode);
  await vi.advanceTimersByTimeAsync(100);
  capture.endHold(false);
  socket.onmessage?.({ data: JSON.stringify({ type: 'final', text: 'synthetic' }) });
  await vi.advanceTimersByTimeAsync(500);
  expect(socket.send).not.toHaveBeenCalled();
  expect(audio.stop).toHaveBeenCalledOnce();
  expect(socket.close).toHaveBeenCalledOnce();
  expect(audio.phase).toHaveBeenLastCalledWith('idle');
});

it('submits only once after returning from cancel to the normal zone at the limit', async () => {
  const capture = useVoiceCapture();
  const hold = capture.startHold();
  await vi.advanceTimersByTimeAsync(0);
  const socket = TestSocket.latest;
  socket.ready();
  await hold;
  capture.setGestureMode('cancel');
  capture.setGestureMode('idle');
  await vi.advanceTimersByTimeAsync(30_000);
  capture.endHold(false);
  await vi.advanceTimersByTimeAsync(160);
  expect(socket.send).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ type: 'stop' }));
  expect(audio.stop).toHaveBeenCalledOnce();
  socket.onmessage?.({ data: JSON.stringify({ type: 'final', text: '' }) });
  await vi.advanceTimersByTimeAsync(0);
  expect(audio.phase).toHaveBeenLastCalledWith('idle');
});

it('captures during connection, discards on cancel and ignores late readiness and errors', async () => {
  const capture = useVoiceCapture();
  const hold = capture.startHold();
  await vi.advanceTimersByTimeAsync(0);
  const socket = TestSocket.latest;
  capture.endHold(true);
  socket.ready();
  socket.onerror?.();
  await hold;
  expect(socket.close).toHaveBeenCalledOnce();
  expect(audio.start).toHaveBeenCalledOnce();
  expect(audio.stop).toHaveBeenCalledOnce();
  expect(socket.send).not.toHaveBeenCalled();
  expect(audio.phase).toHaveBeenLastCalledWith('idle');
});

it('stops late native startup after a right swipe and allows the next recording', async () => {
  let completeStartup!: () => void;
  audio.start.mockImplementationOnce(() => new Promise<void>(resolve => { completeStartup = resolve; }));
  const capture = useVoiceCapture();
  const hold = capture.startHold();
  await vi.advanceTimersByTimeAsync(0);
  TestSocket.latest.ready();
  await vi.advanceTimersByTimeAsync(0);
  capture.endHold(true);
  completeStartup();
  await hold;
  expect(audio.phase).toHaveBeenLastCalledWith('idle');
  expect(audio.phase).not.toHaveBeenCalledWith('recording');
  expect(audio.stop).toHaveBeenCalledOnce();
  const next = capture.startHold();
  await vi.advanceTimersByTimeAsync(0);
  TestSocket.latest.ready();
  await next;
  expect(audio.phase).toHaveBeenLastCalledWith('recording');
  capture.endHold(true);
  expect(audio.phase).toHaveBeenLastCalledWith('idle');
});
