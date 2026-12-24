import {
  voiceParseResponseSchema,
  type VoiceParseResponse,
} from '@shengzhang/contracts';
import { fetch } from 'expo/fetch';
import { z } from 'zod';
import { IncompleteVoiceBatch } from '../features/voice/voiceMapping';
import { VoiceParseError } from '../features/voice/voiceRecovery';

import type { CategoryRow } from '../db/categoryRepository';
import { API_BASE_URL } from '../config/env';
import { getInstallationId } from './installationId';

export { randomUUID as createVoiceOperationId } from 'expo-crypto';

export async function getVoiceStreamUrl(): Promise<string> {
  const baseUrl = API_BASE_URL.replace(/^http/, 'ws');
  return `${baseUrl}/v1/voice/stream?installationId=${encodeURIComponent(
    await getInstallationId(),
  )}`;
}

function buildCategoryTree(categories: CategoryRow[], transcript: string) {
  const activeCategories = categories.filter((category) => !category.isArchived);
  const tree = activeCategories
    .filter((category) => category.parentId === null)
    .map((root) => ({
      name: root.name,
      type: root.type,
      children: activeCategories
        .filter((category) => category.parentId === root.id)
        .map((category) => category.name),
    }));
  if (tree.length <= 80) return tree;
  const rank = (row: typeof tree[number]) =>
    transcript.includes(row.name) || row.children.some(child => transcript.includes(child)) ? 0 : row.name === '其他' ? 1 : 2;
  return tree.sort((a, b) => rank(a) - rank(b)).slice(0, 80);
}

export async function parseVoiceTranscript(
  transcript: string,
  categories: CategoryRow[],
  signal?: AbortSignal,
  operationId?: string,
): Promise<VoiceParseResponse> {
  const response = await fetch(`${API_BASE_URL}/v1/voice/parse-transcript`, {
    method: 'POST',
    signal,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      installationId: await getInstallationId(),
      operationId,
      supportsVoiceReview: true,
      transcript,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai',
      categories: buildCategoryTree(categories, transcript),
    }),
  });
  const payload: unknown = await response.json();
  if (!response.ok) {
    const error = z.object({ error: z.object({ code: z.string() }) }).safeParse(payload);
    if (error.data?.error.code === 'VOICE_REVIEW_REQUIRED') {
      throw new IncompleteVoiceBatch('请核对收支和笔数，每次最多记 5 笔。这次还没入账。');
    }
    throw new VoiceParseError(error.data?.error.code);
  }
  return voiceParseResponseSchema.parse(payload);
}
