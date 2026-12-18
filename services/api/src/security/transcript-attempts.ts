import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { VoiceTranscriptRequest } from '@shengzhang/contracts';

import type { VoiceProvider, VoiceProviderOutput } from '../providers/voice.js';
import type { VoiceQuota } from './voice-quota.js';

const RETRY_WINDOW_MS = 60_000;
type Result = { requestId: string; result: VoiceProviderOutput };

// Every HTTP request still passes the access guard. Keep no text, category
// names or model output after completion, even for a retry.
export class TranscriptAttempts {
  private readonly secret = randomBytes(32);
  private readonly pending = new Map<string, Promise<Result>>();
  private readonly retries = new Map<string, { requestId: string; expires: number }>();

  constructor(private readonly quota: VoiceQuota, private readonly provider: VoiceProvider) {}

  start(input: VoiceTranscriptRequest): Promise<Result> | null {
    const now = Date.now();
    // Entries are inserted in expiration order.
    for (const [key, retry] of this.retries) {
      if (retry.expires > now) break;
      this.retries.delete(key);
    }
    const key = createHmac('sha256', this.secret).update(JSON.stringify(input)).digest('hex');
    const pending = this.pending.get(key);
    if (pending && input.operationId) return pending;

    const retry = this.retries.get(key);
    if (retry) this.retries.delete(key);
    else if (!this.quota.consume(input.installationId)) return null;

    const requestId = retry?.requestId ?? randomUUID();
    const { categories, timezone, transcript } = input;
    const task = Promise.resolve()
      .then(() => this.provider.parseTranscript({ categories, timezone, transcript }))
      .then(result => ({ result, requestId }));
    if (input.operationId) this.pending.set(key, task);
    const finish = (failed: boolean) => {
      this.pending.delete(key);
      // Old clients have no distinct operation ID. Two identical successful
      // utterances from them can be intentional, so only retry failures.
      if (!retry && (failed || input.operationId)) {
        this.retries.delete(key);
        this.retries.set(key, { requestId, expires: Date.now() + RETRY_WINDOW_MS });
      }
    };
    void task.then(() => finish(false), () => finish(true));
    return task;
  }
}
