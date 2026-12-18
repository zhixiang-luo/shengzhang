export type VoiceRecoveryStage = 'recognition' | 'structuring';

export class VoiceParseError extends Error {
  readonly exhausted: boolean;
  readonly reason: 'timeout' | 'provider';

  constructor(code?: string) {
    const exhausted = code === 'VOICE_RATE_LIMITED';
    super(exhausted
      ? '可以用下方文字继续手动记账，明天再试语音。'
      : code === 'VOICE_PROVIDER_TIMEOUT'
        ? '整理超时，已保留听到的内容。'
        : '整理服务暂时不可用，已保留听到的内容。');
    this.exhausted = exhausted;
    this.reason = code === 'VOICE_PROVIDER_TIMEOUT' ? 'timeout' : 'provider';
  }
}

export interface VoiceRecoveryAttempt {
  kind: 'reparse' | 'record' | 'manual';
  transcript: string;
}

export function resolveVoiceRecoveryAttempt({
  stage,
  transcript,
}: {
  stage: VoiceRecoveryStage;
  transcript: string;
}): VoiceRecoveryAttempt {
  const normalizedTranscript = transcript.trim();
  return {
    kind: stage === 'structuring' && normalizedTranscript ? 'reparse' : 'record',
    transcript: normalizedTranscript,
  };
}

export function buildManualEntryRecoveryParams(transcript: string): { note?: string } {
  const normalizedTranscript = transcript.trim();
  return normalizedTranscript ? { note: normalizedTranscript.slice(0, 40) } : {};
}
