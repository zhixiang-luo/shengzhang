import { randomUUID } from 'node:crypto';

import { voiceCategorySchema, voiceTranscriptRequestSchema } from '@shengzhang/contracts';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { z } from 'zod';

import { safeVoiceOutput } from '../providers/safeVoiceOutput.js';
import type { VoiceProvider } from '../providers/voice.js';
import { resolveClientIp } from '../security/client-ip.js';
import type { VoiceAccessDecision, VoiceAccessGuard } from '../security/rate-limit.js';
import { TranscriptAttempts } from '../security/transcript-attempts.js';
import type { VoiceQuota } from '../security/voice-quota.js';

function reviewRequired(reply: FastifyReply) {
  return reply.code(422).send({
    error: { code: 'VOICE_REVIEW_REQUIRED', message: '这次没记账。请核对收支和笔数，每次最多说 5 笔。' },
  });
}

export const voiceRoutes: FastifyPluginAsync<{
  provider: VoiceProvider;
  quota: VoiceQuota;
  partialQuota: VoiceQuota;
  accessGuard: VoiceAccessGuard;
}> = async (app, options) => {
  const attempts = new TranscriptAttempts(options.quota, options.provider);
  const accessLimitError = (
    reply: FastifyReply,
    decision: Extract<VoiceAccessDecision, { allowed: false }>,
  ) => {
    const isGlobalLimit =
      decision.reason === 'GLOBAL_MINUTE_LIMIT' ||
      decision.reason === 'GLOBAL_DAILY_LIMIT';
    reply.header('Retry-After', String(decision.retryAfterSeconds));
    return reply.code(429).send({
      error: {
        code: isGlobalLimit ? 'VOICE_CAPACITY_LIMITED' : 'VOICE_TRAFFIC_LIMITED',
        message: isGlobalLimit
          ? '语音服务当前请求较多，请稍后再试。'
          : '语音请求太频繁，请稍后再试。',
      },
    });
  };

  const providerError = (reply: FastifyReply, error: unknown) => {
    const providerMessage = error instanceof Error ? error.message : '';
    if (error instanceof DOMException && error.name === 'AbortError') {
      return reply.code(503).send({
        error: {
          code: 'VOICE_PROVIDER_TIMEOUT',
          message: '语音服务响应超时，请再说一次。',
        },
      });
    }
    if (providerMessage.includes('ASR_REQUEST_FAILED_402')) {
      return reply.code(503).send({
        error: {
          code: 'VOICE_PROVIDER_BALANCE',
          message: '语音识别额度不足，请联系管理员充值。',
        },
      });
    }
    return reply.code(503).send({
      error: {
        code: 'VOICE_PROVIDER_UNAVAILABLE',
        message: '语音服务暂时不可用，请稍后重试。',
      },
    });
  };

  app.post('/v1/voice/transcribe', async (request, reply) => {
    const access = options.accessGuard.consume(resolveClientIp(request.raw));
    if (!access.allowed) return accessLimitError(reply, access);

    const startedAt = performance.now();
    const data = await request.file();
    if (!data) {
      return reply.code(400).send({
        error: { code: 'AUDIO_REQUIRED', message: '缺少语音文件。' },
      });
    }
    const audio = await data.toBuffer();
    if (audio.byteLength === 0) {
      return reply.code(400).send({
        error: { code: 'AUDIO_EMPTY', message: '语音文件为空。' },
      });
    }
    const installationField = data.fields.installationId;
    const installationValue = Array.isArray(installationField)
      ? installationField[0]
      : installationField;
    const installationId =
      installationValue &&
      typeof installationValue === 'object' &&
      'value' in installationValue &&
      typeof installationValue.value === 'string'
        ? installationValue.value
        : null;
    if (!installationId) {
      return reply.code(400).send({
        error: { code: 'INSTALLATION_ID_REQUIRED', message: '缺少安装标识。' },
      });
    }
    if (!options.partialQuota.consume(installationId)) {
      return reply.code(429).send({
        error: {
          code: 'VOICE_PARTIAL_RATE_LIMITED',
          message: '实时字幕请求太频繁，请稍后再试。',
        },
      });
    }
    try {
      const transcript = await options.provider.transcribe({
        audio,
        mimeType: data.mimetype,
      });
      return {
        transcript,
        latencyMs: Math.round(performance.now() - startedAt),
      };
    } catch (error) {
      request.log.error({ err: error }, 'Voice partial transcription failed');
      return providerError(reply, error);
    }
  });

  app.post('/v1/voice/parse-transcript', async (request, reply) => {
    const access = options.accessGuard.consume(resolveClientIp(request.raw));
    if (!access.allowed) return accessLimitError(reply, access);

    const startedAt = performance.now();
    const parsedBody = voiceTranscriptRequestSchema.safeParse(request.body);
    if (!parsedBody.success) {
      return reply.code(400).send({
        error: {
          code: 'INVALID_TRANSCRIPT',
          message: '语音文字格式不正确，请再说一次。',
        },
      });
    }
    const attempt = attempts.start(parsedBody.data);
    if (!attempt) {
      return reply.code(429).send({
        error: {
          code: 'VOICE_RATE_LIMITED',
          message: '今天的语音次数用完了，明天再试。',
        },
      });
    }
    try {
      const { result, requestId } = await attempt;
      const safe = safeVoiceOutput(result, parsedBody.data.supportsVoiceReview);
      if (!safe) return reviewRequired(reply);
      return {
        requestId,
        ...safe,
        latencyMs: Math.round(performance.now() - startedAt),
      };
    } catch (error) {
      request.log.error({ reason: 'provider_failure' }, 'Voice transcript parsing failed');
      return providerError(reply, error);
    }
  });

  app.post('/v1/voice/parse', async (request, reply) => {
    const access = options.accessGuard.consume(resolveClientIp(request.raw));
    if (!access.allowed) return accessLimitError(reply, access);

    const startedAt = performance.now();
    const data = await request.file();

    if (!data) {
      return reply.code(400).send({
        error: { code: 'AUDIO_REQUIRED', message: '缺少语音文件。' },
      });
    }

    const audio = await data.toBuffer();
    if (audio.byteLength === 0) {
      return reply.code(400).send({
        error: { code: 'AUDIO_EMPTY', message: '语音文件为空。' },
      });
    }

    const timezoneField = data.fields.timezone;
    const timezoneValue = Array.isArray(timezoneField) ? timezoneField[0] : timezoneField;
    const timezone =
      timezoneValue && typeof timezoneValue === 'object' && 'value' in timezoneValue && typeof timezoneValue.value === 'string'
        ? timezoneValue.value
        : 'Asia/Shanghai';
    const installationField = data.fields.installationId;
    const installationValue = Array.isArray(installationField)
      ? installationField[0]
      : installationField;
    const installationId =
      installationValue &&
      typeof installationValue === 'object' &&
      'value' in installationValue &&
      typeof installationValue.value === 'string'
        ? installationValue.value
        : null;
    if (!installationId) {
      return reply.code(400).send({
        error: { code: 'INSTALLATION_ID_REQUIRED', message: '缺少安装标识。' },
      });
    }
    if (!options.quota.consume(installationId)) {
      return reply.code(429).send({
        error: {
          code: 'VOICE_RATE_LIMITED',
          message: '今天的语音次数用完了，明天再试。',
        },
      });
    }

    const categoryField = data.fields.categoryTree;
    const categoryValue = Array.isArray(categoryField) ? categoryField[0] : categoryField;
    const categoryJson =
      categoryValue &&
      typeof categoryValue === 'object' &&
      'value' in categoryValue &&
      typeof categoryValue.value === 'string'
        ? categoryValue.value
        : '[]';
    const categories = z.array(voiceCategorySchema).parse(JSON.parse(categoryJson));

    let result: Awaited<ReturnType<VoiceProvider['parse']>>;
    try {
      result = await options.provider.parse({
        audio,
        mimeType: data.mimetype,
        timezone,
        categories,
      });
    } catch (error) {
      request.log.error({ err: error }, 'Voice provider request failed');
      return providerError(reply, error);
    }

    const safe = safeVoiceOutput(result);
    if (!safe) return reviewRequired(reply);
    return {
      requestId: randomUUID(),
      ...safe,
      latencyMs: Math.round(performance.now() - startedAt),
    };
  });
};
