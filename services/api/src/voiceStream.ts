import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';

import type { FastifyBaseLogger } from 'fastify';
import WebSocket, { WebSocketServer } from 'ws';
import { z } from 'zod';

import { resolveClientIp } from './security/client-ip.js';
import type { VoiceAccessGuard } from './security/rate-limit.js';
import type { VoiceQuota } from './security/voice-quota.js';
import { isFinalRecognitionPacket } from './voiceStreamState.js';

const VOLCANO_WS_URL = 'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel';
const AUDIO_CHUNK_BYTES = 6400;
const CONNECT_TIMEOUT_MS = 6000;
const asrResponse = z.object({ result: z.object({ text: z.string().optional() }).optional() });
const FINAL_TIMEOUT_MS = 3000;

type StreamOptions = {
  apiKey: string;
  resourceId: string;
  quota: VoiceQuota;
  accessGuard: VoiceAccessGuard;
  maxStreamBytes: number;
  maxStreamMs: number;
  maxConcurrentPerIp: number;
  maxConcurrentGlobal: number;
  logger: FastifyBaseLogger;
};

type ClientMessage =
  | { type: 'ready' }
  | { type: 'partial'; text: string }
  | { type: 'final'; text: string }
  | { type: 'error'; code: string; message: string };

function buildFrame(messageType: number, flags: number, payload: Buffer): Buffer {
  const header = Buffer.from([
    0x11,
    (messageType << 4) | flags,
    messageType === 0x01 ? 0x10 : 0x00,
    0x00,
  ]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(payload.length);
  return Buffer.concat([header, length, payload]);
}

function parseFrame(buffer: Buffer) {
  if (buffer.length < 4) return null;
  const headerSize = (buffer.readUInt8(0) & 0x0f) * 4;
  const messageType = buffer.readUInt8(1) >> 4;
  const flags = buffer.readUInt8(1) & 0x0f;
  if (headerSize < 4 || headerSize > buffer.length) return null;
  // A provider error has a code before its size, unlike recognition frames.
  if (messageType === 0x0f) return { messageType, final: false, payload: Buffer.alloc(0) };
  let offset = headerSize;
  let sequence: number | null = null;
  if (flags & 0x01) {
    if (offset + 4 > buffer.length) return null;
    sequence = buffer.readInt32BE(offset);
    offset += 4;
  }
  if (offset + 4 > buffer.length) return null;
  const payloadSize = buffer.readUInt32BE(offset);
  offset += 4;
  if (offset + payloadSize > buffer.length) return null;
  return {
    messageType,
    final: isFinalRecognitionPacket(flags, sequence),
    payload: buffer.subarray(offset, offset + payloadSize),
  };
}

class VolcanoVoiceSession {
  private readonly upstream: WebSocket;
  private readonly audioQueue: Buffer[] = [];
  private audioBuffer = Buffer.alloc(0);
  private ready = false;
  private stopping = false;
  private finished = false;
  private latestText = '';
  private receivedAudioBytes = 0;
  private finalTimeout: ReturnType<typeof setTimeout> | null = null;
  private maxSessionTimer: ReturnType<typeof setTimeout>;

  constructor(
    private readonly client: WebSocket,
    installationId: string,
    private readonly options: StreamOptions,
  ) {
    this.upstream = new WebSocket(VOLCANO_WS_URL, {
      headers: {
        'X-Api-Key': options.apiKey,
        'X-Api-Resource-Id': options.resourceId,
        'X-Api-Connect-Id': randomUUID(),
      },
    });
    this.maxSessionTimer = setTimeout(
      () => this.abort('VOLCANO_CONNECT_TIMEOUT', '语音连接超时，请重试。'),
      CONNECT_TIMEOUT_MS,
    );
    this.maxSessionTimer.unref();
    this.upstream.on('open', () => this.handleUpstreamOpen(installationId));
    this.upstream.on('message', (data) => this.handleUpstreamMessage(Buffer.from(data as Buffer)));
    this.upstream.on('error', () => {
      this.abort('VOLCANO_CONNECTION_FAILED', '语音连接中断，请重试。');
    });
    this.upstream.on('close', () => {
      if (!this.finished) this.abort('VOLCANO_CLOSED', '语音连接中断，请重试。');
    });
  }

  private handleUpstreamOpen(installationId: string) {
    if (this.finished) return;
    const sent = this.sendUpstream(
      buildFrame(
        0x01,
        0x00,
        Buffer.from(
          JSON.stringify({
            user: { uid: installationId.slice(0, 64) },
            audio: {
              format: 'pcm',
              codec: 'raw',
              rate: 16_000,
              bits: 16,
              channel: 1,
            },
            request: {
              model_name: 'bigmodel',
              enable_itn: true,
              enable_ddc: true,
              enable_punc: true,
              show_utterances: true,
            },
          }),
        ),
      ),
    );
    if (!sent) return;
    clearTimeout(this.maxSessionTimer);
    this.maxSessionTimer = setTimeout(
      () => this.abort('VOICE_STREAM_TOO_LONG', '单次语音时间过长，请缩短后重试。'),
      this.options.maxStreamMs,
    );
    this.maxSessionTimer.unref();
    this.ready = true;
    this.send({ type: 'ready' });
    for (const chunk of this.audioQueue.splice(0)) this.appendAudio(chunk);
  }

  pushAudio(chunk: Buffer) {
    if (this.stopping || this.finished) return;
    this.receivedAudioBytes += chunk.byteLength;
    if (this.receivedAudioBytes > this.options.maxStreamBytes) {
      this.abort('VOICE_AUDIO_TOO_LARGE', '单次语音时间过长，请缩短后重试。');
      return;
    }
    if (!this.ready) {
      this.audioQueue.push(chunk);
      return;
    }
    this.appendAudio(chunk);
  }

  private appendAudio(chunk: Buffer) {
    if (this.stopping || this.finished) return;
    this.audioBuffer = Buffer.concat([this.audioBuffer, chunk]);
    while (this.audioBuffer.length >= AUDIO_CHUNK_BYTES) {
      const packet = this.audioBuffer.subarray(0, AUDIO_CHUNK_BYTES);
      this.audioBuffer = this.audioBuffer.subarray(AUDIO_CHUNK_BYTES);
      if (!this.sendUpstream(buildFrame(0x02, 0x00, packet))) return;
    }
  }

  private sendUpstream(frame: Buffer): boolean {
    if (this.finished) return false;
    if (this.upstream.readyState === WebSocket.OPEN) {
      try {
        this.upstream.send(frame);
        return true;
      } catch {
        // A transport failure can race the OPEN check.
      }
    }
    this.abort('VOLCANO_CONNECTION_FAILED', '语音连接中断，请重试。');
    return false;
  }

  stop() {
    if (this.stopping || this.finished) return;
    if (!this.ready) {
      this.abort('VOICE_NOT_READY', '语音还没连上，请重试。');
      return;
    }
    this.stopping = true;
    const finalPayload = Buffer.concat([
      this.audioBuffer,
      Buffer.alloc(AUDIO_CHUNK_BYTES),
    ]);
    this.audioBuffer = Buffer.alloc(0);
    if (!this.sendUpstream(buildFrame(0x02, 0x02, finalPayload))) return;
    clearTimeout(this.maxSessionTimer);
    this.finalTimeout = setTimeout(
      () => this.abort('VOLCANO_FINAL_TIMEOUT', '语音识别超时，请重试。'),
      FINAL_TIMEOUT_MS,
    );
  }

  private handleUpstreamMessage(buffer: Buffer) {
    if (this.finished) return;
    const frame = parseFrame(buffer);
    if (!frame) return;
    if (frame.messageType === 0x0f) {
      this.abort('VOLCANO_ASR_ERROR', '语音识别失败，请重试。');
      return;
    }
    if (frame.messageType !== 0x09) return;
    try {
      const payload = asrResponse.parse(JSON.parse(frame.payload.toString()));
      const text = payload.result?.text?.trim();
      if (frame.final) {
        if (!this.stopping || text === undefined || (!text && this.latestText)) {
          this.abort('VOLCANO_INCOMPLETE', '语音结果不完整，请重试。');
          return;
        }
        this.send({ type: 'final', text });
        this.close();
      } else if (text && text !== this.latestText) {
        this.latestText = text;
        this.send({ type: 'partial', text });
      }
    } catch {
      this.abort('VOLCANO_INVALID_RESPONSE', '语音结果不完整，请重试。');
    }
  }

  private send(message: ClientMessage) {
    if (this.client.readyState === WebSocket.OPEN) {
      try {
        this.client.send(JSON.stringify(message));
      } catch {
        this.close();
      }
    }
  }

  // A disconnected client has abandoned the recording. Never flush its audio.
  close() {
    if (this.finished) return;
    this.finished = true;
    this.audioQueue.length = 0;
    this.audioBuffer = Buffer.alloc(0);
    this.latestText = '';
    clearTimeout(this.maxSessionTimer);
    if (this.finalTimeout) clearTimeout(this.finalTimeout);
    if (
      this.upstream.readyState === WebSocket.OPEN ||
      this.upstream.readyState === WebSocket.CONNECTING
    ) {
      this.upstream.close();
    }
    this.closeClient();
  }

  private closeClient() {
    if (this.client.readyState === WebSocket.OPEN) this.client.close();
  }

  private abort(code: string, message: string) {
    if (this.finished) return;
    this.send({ type: 'error', code, message });
    this.close();
  }
}

function rejectUpgrade(
  socket: NodeJS.WritableStream & { destroy(): void },
  status: string,
  retryAfterSeconds?: number,
) {
  const retryAfter = retryAfterSeconds
    ? `Retry-After: ${retryAfterSeconds}\r\n`
    : '';
  socket.write(
    `HTTP/1.1 ${status}\r\nConnection: close\r\n${retryAfter}Content-Length: 0\r\n\r\n`,
  );
  socket.destroy();
}

export function attachVoiceStreamServer(server: Server, options: StreamOptions) {
  const wss = new WebSocketServer({ noServer: true });
  const activeByIp = new Map<string, number>();
  let activeGlobal = 0;

  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname !== '/v1/voice/stream') return;
    const installationId = url.searchParams.get('installationId');
    if (!installationId) {
      rejectUpgrade(socket, '400 Bad Request');
      return;
    }
    const ip = resolveClientIp(request);
    const access = options.accessGuard.consume(ip);
    if (!access.allowed) {
      rejectUpgrade(socket, '429 Too Many Requests', access.retryAfterSeconds);
      return;
    }
    if (!options.quota.consume(installationId)) {
      rejectUpgrade(socket, '429 Too Many Requests', 60);
      return;
    }
    if (
      activeGlobal >= options.maxConcurrentGlobal ||
      (activeByIp.get(ip) ?? 0) >= options.maxConcurrentPerIp
    ) {
      rejectUpgrade(socket, '503 Service Unavailable', 5);
      return;
    }
    wss.handleUpgrade(request, socket, head, (client) => {
      activeGlobal += 1;
      activeByIp.set(ip, (activeByIp.get(ip) ?? 0) + 1);
      client.once('close', () => {
        activeGlobal = Math.max(0, activeGlobal - 1);
        const next = Math.max(0, (activeByIp.get(ip) ?? 1) - 1);
        if (next === 0) activeByIp.delete(ip);
        else activeByIp.set(ip, next);
      });
      wss.emit('connection', client, request);
    });
  });

  wss.on('connection', (client, request) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const installationId = url.searchParams.get('installationId') ?? 'unknown';
    const session = new VolcanoVoiceSession(client, installationId, options);
    client.on('message', (data, isBinary) => {
      if (isBinary) {
        session.pushAudio(Buffer.from(data as Buffer));
        return;
      }
      try {
        const message = JSON.parse(data.toString()) as { type?: string };
        if (message.type === 'stop') session.stop();
      } catch {
        // Ignore malformed client control messages.
      }
    });
    client.on('close', () => session.close());
    client.on('error', () => {
      session.close();
      options.logger.error('Voice WebSocket client failed');
    });
  });

  return wss;
}
