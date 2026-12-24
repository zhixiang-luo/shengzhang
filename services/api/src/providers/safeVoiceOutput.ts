import { inspectVoiceEvidence } from '@shengzhang/domain/voice-evidence';
import type { VoiceProviderOutput } from './voice.js';

/** Older apps can repair a missing amount but silently default an absent type to expense. */
export function safeVoiceOutput(result: VoiceProviderOutput, review = false) {
  const check = inspectVoiceEvidence(result.transcript, result.entries);
  if (check.extra || check.overflow) return null;
  if (!review && check.rows.some(row => row.checkType)) return null;
  const unresolved = new Set(result.unresolvedFields);
  const entries = result.entries.map((entry, index) => {
    const { checkType, checkAmount } = check.rows[index]!;
    if (checkType) unresolved.add('entries[' + index + '].type');
    if (checkAmount) {
      unresolved.add('entries[' + index + '].amountMinor');
      unresolved.add('entries[' + index + '].amountConflict');
    }
    return { ...entry, type: checkType ? undefined : entry.type, amountMinor: checkAmount ? undefined : entry.amountMinor };
  });
  return { transcript: result.transcript, entries, unresolvedFields: [...unresolved] };
}
