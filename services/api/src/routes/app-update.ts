import type { AppUpdatePolicyConfig } from '@shengzhang/contracts';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { compareAppVersions } from '../app-update-version.js';

const querySchema = z.object({
  platform: z.enum(['android', 'ios']),
  currentVersion: z.string().regex(/^\d+\.\d+\.\d+$/),
});

export const appUpdateRoutes: FastifyPluginAsync<{
  policy: AppUpdatePolicyConfig;
}> = async (app, options) => {
  app.get('/v1/app/update-policy', async (request, reply) => {
    const parsed = querySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({
        error: {
          code: 'INVALID_APP_UPDATE_REQUEST',
          message: '更新检查参数不正确。',
        },
      });
    }

    const { platform, currentVersion } = parsed.data;
    const platformPolicy = options.policy[platform];
    const belowMinimum =
      compareAppVersions(currentVersion, platformPolicy.minimumSupportedVersion) < 0;
    const belowLatest =
      compareAppVersions(currentVersion, platformPolicy.latestVersion) < 0;
    const updateType = !platformPolicy.downloadUrl
      ? 'none'
      : belowMinimum
        ? 'required'
        : belowLatest
          ? 'optional'
          : 'none';

    const title =
      updateType === 'required'
        ? '需要更新声账'
        : updateType === 'optional'
          ? '有新版本可选'
          : '当前版本可用';
    const message =
      updateType === 'required'
        ? '请直接覆盖安装最新版本。不要先卸载，以免丢失本机账本。'
        : updateType === 'optional'
          ? '更新前建议先导出并验证备份。请直接覆盖安装，不要先卸载。'
          : '当前版本可正常使用。';

    return {
      platform,
      currentVersion,
      latestVersion: platformPolicy.latestVersion,
      minimumSupportedVersion: platformPolicy.minimumSupportedVersion,
      updateType,
      downloadUrl: platformPolicy.downloadUrl,
      releaseNotes: platformPolicy.releaseNotes ?? [],
      requiresReinstall:
        platformPolicy.requiresReinstall ?? Boolean(platformPolicy.downloadUrl),
      title,
      message,
    };
  });
};
