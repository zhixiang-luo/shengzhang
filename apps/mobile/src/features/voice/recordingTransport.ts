import { z } from 'zod';

const READY_MS = 6000;
const FINAL_MS = 6000;
// Six seconds of 16 kHz mono PCM16. No file, disk queue or background retry.
const MAX_BUFFER_BYTES = 16_000 * 2 * (READY_MS / 1000);
const connectionError = '语音连接中断，这次没有记入账本。';

const streamEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready') }),
  z.object({ type: z.literal('partial'), text: z.string() }),
  z.object({ type: z.literal('final'), text: z.string() }),
  z.object({ type: z.literal('error'), code: z.string().optional() }),
]);

type TransportFailure = 'connection' | 'timeout' | 'provider';

interface VoiceEvents {
  partial: (text: string) => void;
  final: (text: string) => void;
  failed: (message: string, reason: TransportFailure) => void;
}

export function createRecordingTransport(url: Promise<string>, events: VoiceEvents) {
  let socket: WebSocket | null = null;
  let phase: 'connecting' | 'ready' | 'finishing' | 'closed' = 'connecting';
  let released = false;
  let bufferedBytes = 0;
  const pending: ArrayBuffer[] = [];
  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  let timeout = setTimeout(() => fail('语音连接超时，请重新说或手动记账。', 'timeout'), READY_MS);

  function close() {
    if (phase === 'closed') return;
    phase = 'closed';
    clearTimeout(timeout);
    clearTimeout(stopTimer);
    pending.length = 0;
    bufferedBytes = 0;
    const current = socket;
    socket = null;
    current?.close();
  }

  function fail(message = connectionError, reason: TransportFailure = 'connection') {
    if (phase === 'closed') return;
    close();
    events.failed(message, reason);
  }

  function send(data: ArrayBuffer | string) {
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      fail();
      return false;
    }
    try {
      socket.send(data);
      return true;
    } catch {
      fail();
      return false;
    }
  }

  function finishWhenReady() {
    if (!released || phase !== 'ready') return;
    phase = 'finishing';
    stopTimer = setTimeout(() => {
      if (phase === 'finishing') send(JSON.stringify({ type: 'stop' }));
    }, 150);
    timeout = setTimeout(() => fail('语音识别超时，请重新说或手动记账。', 'timeout'), FINAL_MS);
  }

  void url.then(address => {
    if (phase === 'closed') return;
    socket = new WebSocket(address);
    socket.onerror = () => fail();
    socket.onclose = () => fail();
    socket.onmessage = event => {
      if (phase === 'closed') return;
      let raw: unknown;
      try {
        raw = JSON.parse(String(event.data));
      } catch {
        fail();
        return;
      }
      const result = streamEvent.safeParse(raw);
      if (!result.success) return fail();
      const message = result.data;
      switch (message.type) {
        case 'ready':
          if (phase !== 'connecting') return;
          clearTimeout(timeout);
          phase = 'ready';
          for (const chunk of pending) if (!send(chunk)) return;
          pending.length = 0;
          bufferedBytes = 0;
          finishWhenReady();
          return;
        case 'partial':
          events.partial(message.text);
          return;
        case 'final':
          if (phase !== 'finishing') return fail();
          close();
          events.final(message.text.trim());
          return;
        case 'error':
          if (message.code === 'VOLCANO_CONNECT_TIMEOUT' || message.code === 'VOLCANO_FINAL_TIMEOUT') {
            return fail('语音识别超时，请重新说或手动记账。', 'timeout');
          }
          if (message.code === 'VOLCANO_INCOMPLETE' || message.code === 'VOLCANO_INVALID_RESPONSE' ||
              message.code === 'VOLCANO_ASR_ERROR') {
            return fail('语音识别没有完成，请重新说或手动记账。', 'provider');
          }
          return fail(message.code === 'VOICE_STREAM_TOO_LONG' || message.code === 'VOICE_AUDIO_TOO_LARGE'
            ? '录音时间过长，请缩短后重试。' : connectionError);
      }
    };
  }).catch(() => fail());

  return {
    close,
    push(data: ArrayBuffer) {
      if (released || phase === 'closed' || !data.byteLength) return;
      if (phase === 'ready') {
        send(data);
      } else if (phase === 'connecting') {
        bufferedBytes += data.byteLength;
        if (bufferedBytes > MAX_BUFFER_BYTES) return fail('语音连接超时，请重新说或手动记账。', 'timeout');
        pending.push(data.slice(0));
      }
    },
    release() {
      if (released || phase === 'closed') return;
      released = true;
      finishWhenReady();
    },
  };
}
