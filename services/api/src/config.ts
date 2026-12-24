import { appUpdateReleaseNoteSchema } from '@shengzhang/contracts';
import { z } from 'zod';

const appUpdateReleaseNotesSchema = z
  .string()
  .default('[]')
  .transform((value, ctx) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      ctx.addIssue({
        code: 'custom',
        message: '更新说明必须是 JSON 字符串数组。',
      });
      return z.NEVER;
    }

    const result = z.array(appUpdateReleaseNoteSchema).max(6).safeParse(parsed);
    if (!result.success) {
      ctx.addIssue({
        code: 'custom',
        message: '更新说明必须是最多 6 条、每条不超过 120 字的字符串数组。',
      });
      return z.NEVER;
    }
    return result.data;
  });

const environmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().positive().default(8787),
  DATABASE_URL: z.string().url().optional(),
  JWT_SECRET: z.string().min(32).optional(),
  WECHAT_APP_ID: z.string().optional(),
  WECHAT_APP_SECRET: z.string().optional(),
  VOICE_PROVIDER: z.enum(['mock', 'cloud']).default('mock'),
  ASR_PROVIDER: z.enum(['siliconflow', 'volcano']).default('siliconflow'),
  VOICE_DAILY_LIMIT: z.coerce.number().int().positive().default(20),
  VOICE_PARTIAL_DAILY_LIMIT: z.coerce.number().int().positive().default(300),
  VOICE_IP_MINUTE_LIMIT: z.coerce.number().int().positive().default(30),
  VOICE_IP_DAILY_LIMIT: z.coerce.number().int().positive().default(600),
  VOICE_GLOBAL_MINUTE_LIMIT: z.coerce.number().int().positive().default(120),
  VOICE_GLOBAL_DAILY_LIMIT: z.coerce.number().int().positive().default(5000),
  VOICE_MAX_STREAM_BYTES: z.coerce.number().int().positive().default(960_000),
  VOICE_MAX_STREAM_MS: z.coerce.number().int().positive().default(32_000),
  VOICE_MAX_CONCURRENT_PER_IP: z.coerce.number().int().positive().default(8),
  VOICE_MAX_CONCURRENT_GLOBAL: z.coerce.number().int().positive().default(80),
  SILICONFLOW_API_KEY: z.string().optional(),
  SILICONFLOW_BASE_URL: z.string().url().default('https://api.siliconflow.cn/v1'),
  SILICONFLOW_ASR_MODEL: z.string().default('Qwen/Qwen3-ASR-1.7B'),
  VOLCENGINE_ASR_API_KEY: z.string().optional(),
  VOLCENGINE_ASR_RESOURCE_ID: z.string().default('volc.seedasr.sauc.duration'),
  DEEPSEEK_API_KEY: z.string().optional(),
  DEEPSEEK_BASE_URL: z.string().url().default('https://api.deepseek.com'),
  DEEPSEEK_MODEL: z.string().default('deepseek-chat'),
  SCREEN_VISION_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  SCREEN_VISION_API_KEY: z.string().optional(),
  DASHSCOPE_API_KEY: z.string().optional(),
  SCREEN_VISION_BASE_URL: z.string().url().default('https://api.deepseek.com'),
  SCREEN_VISION_MODEL: z.string().default('deepseek-flash'),
  SCREEN_VISION_DAILY_LIMIT: z.coerce.number().int().positive().default(20),
  SCREEN_VISION_GLOBAL_DAILY_LIMIT: z.coerce.number().int().positive().default(500),
  SCREEN_VISION_IP_MINUTE_LIMIT: z.coerce.number().int().positive().default(10),
  ALIYUN_ACCESS_KEY_ID: z.string().optional(),
  ALIYUN_ACCESS_KEY_SECRET: z.string().optional(),
  ANALYTICS_ENABLED: z.enum(['true', 'false']).default('true').transform((value) => value === 'true'),
  ANALYTICS_DATA_DIR: z.string().min(1).default('.analytics'),
  ANALYTICS_HASH_SALT: z.string().min(16).optional(),
  FEEDBACK_DATA_DIR: z.string().min(1).default('.feedback'),
  FEEDBACK_HASH_SALT: z.string().min(16).optional(),
  APP_UPDATE_ANDROID_LATEST_VERSION: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/)
    .default('0.3.5'),
  APP_UPDATE_ANDROID_MINIMUM_VERSION: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/)
    .default('0.1.4'),
  APP_UPDATE_ANDROID_DOWNLOAD_URL: z
    .url()
    .default(
      'https://download.bigai.xin/releases/shengzhang-0.3.5-preview.apk?download=latest&version=0.3.5',
    ),
  APP_UPDATE_ANDROID_RELEASE_NOTES: z.preprocess(value => value ?? JSON.stringify([
    '搜索里输入「上月打车花了多少」点搜索，查全部匹配的收支合计。切到「最近记入」可找刚补记的账。',
    '语音金额或收支方向有疑点时，核对标出的行后一起保存。普通记账仍然松手即记。',
    '月度回顾新增分类变化和明细。设置 → 数据安全 → 验证备份与试恢复，可选回 JSON 检查与本机是否一致。',
    '先导出并验证 JSON 备份，再下载新版直接覆盖安装。不要卸载旧版。',
  ]), appUpdateReleaseNotesSchema),
  APP_UPDATE_IOS_LATEST_VERSION: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/)
    .default('0.1.4'),
  APP_UPDATE_IOS_MINIMUM_VERSION: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/)
    .default('0.1.4'),
  APP_UPDATE_IOS_DOWNLOAD_URL: z.url().optional(),
  APP_UPDATE_IOS_RELEASE_NOTES: appUpdateReleaseNotesSchema,
});

export type Environment = z.infer<typeof environmentSchema>;

export function loadEnvironment(): Environment {
  return environmentSchema.parse(process.env);
}
