import { importRecognitionRequestSchema } from '@shengzhang/contracts';
import type { FastifyPluginAsync } from 'fastify';

import { recognizeImportHeaders } from '../providers/import-recognition.js';
import { resolveClientIp } from '../security/client-ip.js';
import { InMemoryFixedWindowRateLimiter } from '../security/rate-limit.js';
import { shanghaiDateKey } from '../security/voice-quota.js';

export const importRecognitionRoutes: FastifyPluginAsync<{
  credentials: { apiKey: string; baseUrl: string; model: string } | null;
}> = async (app, { credentials }) => {
  const limiter = new InMemoryFixedWindowRateLimiter();
  const failed = { status: 'recognition_failed' } as const;
  let active = 0;
  // Keep parser diagnostics (which may quote input) out of logs and responses.
  app.setErrorHandler((error: Error & { statusCode?: number }, _request, reply) => {
    return reply.header('Cache-Control', 'no-store').code(error.statusCode ?? 500).send(failed);
  });
  app.post('/v1/import/recognize', { bodyLimit: 32 * 1024 }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = importRecognitionRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send(failed);
    if (!credentials) return reply.code(503).send(failed);
    if (active >= 8) return reply.header('Retry-After', '2').code(429).send(failed);
    const ip = resolveClientIp(request.raw);
    const day = shanghaiDateKey(new Date());
    const rules = [
      { key: `minute:${ip}`, limit: 6, windowMs: 60_000 },
      { key: `day:${day}:${ip}`, limit: 30, windowMs: 86_400_000 },
      { key: `global:${day}`, limit: 500, windowMs: 86_400_000 },
    ];
    for (const rule of rules) {
      const quota = limiter.consume(rule.key, rule);
      if (!quota.allowed) return reply.header('Retry-After', quota.retryAfterSeconds).code(429).send(failed);
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    const timer = setTimeout(abort, 10_000);
    reply.raw.once('close', abort);
    active += 1;
    try {
      return await recognizeImportHeaders(parsed.data.headers, credentials, controller.signal);
    } catch {
      return reply.code(503).send(failed);
    } finally {
      active -= 1;
      clearTimeout(timer);
      reply.raw.off('close', abort);
    }
  });
};
