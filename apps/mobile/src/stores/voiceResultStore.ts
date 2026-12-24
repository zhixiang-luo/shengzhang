import type { ResolvedVoiceDraftEntry, ResolvedVoiceEntry } from '@shengzhang/domain';
import { create } from 'zustand';
import type { AppDatabase } from '../db/schema-types';
import { createVoiceBatch, softDeleteVoiceBatch } from '../db/transactionRepository';
import { normalizedVoiceSaveError } from '../db/voiceSaveError';
import { trackAnalyticsEvent } from '../services/analytics';
import { refreshAfterVoiceWrite } from '../services/useForegroundRefresh';

export interface VoiceTiming { released: number; final: number; parsed: number }
export interface VoiceResult {
  requestId: string;
  transcript: string;
  entries: ResolvedVoiceEntry[];
}
export interface PendingVoiceResult extends Omit<VoiceResult, 'entries'> {
  entries: ResolvedVoiceDraftEntry[];
}
interface Receipt {
  result: VoiceResult;
  status: 'saved' | 'existing' | 'failed' | 'undone';
  ids: string[];
  error: string | null;
  openedAt: number | null;
  timing: VoiceTiming | null;
}
interface VoiceResultState {
  receipt: Receipt | null;
  pending: PendingVoiceResult | null;
  setPending: (draft: PendingVoiceResult) => void;
  clearPending: (id: string) => void;
  setResult: (result: VoiceResult, db: AppDatabase, timing?: VoiceTiming) => void;
  finishPending: (id: string, result: VoiceResult | null, db: AppDatabase) => void;
  retry: (id: string, db: AppDatabase) => void;
  opened: (id: string) => void;
  undo: (id: string, db: AppDatabase) => boolean;
  clear: (id: string) => void;
}

export const UNDO_MS = 8000;
const duration = (elapsed: number) => Math.max(0, Math.min(43_200_000, Math.round(elapsed)));
function refresh() {
  try { refreshAfterVoiceWrite(); } catch { /* The transaction is committed. Read again on focus. */ }
}

// A synchronous, request-scoped commit has one owner. Rendering or remounting
// a sheet never writes to SQLite. Recovery and retry aren't automatic saves.
export const useVoiceResultStore = create<VoiceResultState>((set, get) => {
  function commit(result: VoiceResult, db: AppDatabase, timing: VoiceTiming | null) {
    const base = { result, error: null, openedAt: null, timing };
    let saved: ReturnType<typeof createVoiceBatch>;
    try {
      saved = createVoiceBatch(db, result);
    } catch (error) {
      const failure = normalizedVoiceSaveError(error);
      set({ pending: null, receipt: { ...base, ids: [], status: 'failed', error: failure.message } });
      trackAnalyticsEvent('voice_failed', { reason: 'save_failed', errorCode: failure.code });
      return;
    }
    const committed = performance.now();
    set({ pending: null, receipt: { ...base, ids: saved.transactionIds, status: saved.inserted ? 'saved' : 'existing' } });
    if (saved.inserted) {
      trackAnalyticsEvent('voice_saved', { entryCount: result.entries.length });
      if (timing) trackAnalyticsEvent('voice_auto_saved', {
        durationMs: duration(committed - timing.released),
        finalMs: duration(timing.final - timing.released),
        parsedMs: duration(timing.parsed - timing.released),
      });
    }
    refresh();
  }
  return {
    receipt: null, pending: null,
    setPending: pending => { if (!get().pending && !get().receipt) set({ pending }); },
    clearPending: id => { if (get().pending?.requestId === id) set({ pending: null }); },
    setResult(result, db, timing) {
      if (!get().pending && !get().receipt) commit(result, db, timing ?? null);
    },
    finishPending(id, confirmed, db) {
      if (get().pending?.requestId !== id || get().receipt) return;
      if (confirmed?.requestId === id) commit(confirmed, db, null);
      else get().clearPending(id);
    },
    retry(id, db) {
      const r = get().receipt;
      if (r?.result.requestId === id && r.status === 'failed') commit(r.result, db, null);
    },
    opened(id) {
      const r = get().receipt;
      if (!r || r.result.requestId !== id || r.openedAt !== null || r.status === 'failed') return;
      const openedAt = performance.now();
      set({ receipt: { ...r, openedAt } });
      if (r.status === 'saved' && r.timing) {
        trackAnalyticsEvent('voice_result_visible', { durationMs: duration(openedAt - r.timing.released) });
      }
    },
    undo(id, db) {
      const r = get().receipt;
      if (r?.result.requestId !== id || r.status !== 'saved' || r.openedAt === null) return false;
      if (performance.now() - r.openedAt >= UNDO_MS) {
        set({ receipt: { ...r, error: '撤销时间已过，请到明细中修改。' } });
        return false;
      }
      try { softDeleteVoiceBatch(db, id, r.ids); }
      catch {
        set({ receipt: { ...r, error: '未能撤销，请核对账本后重试。' } });
        return false;
      }
      set({ receipt: { ...r, status: 'undone' } });
      trackAnalyticsEvent('voice_undone', { entryCount: r.ids.length });
      refresh();
      return true;
    },
    clear: id => { if (get().receipt?.result.requestId === id) set({ receipt: null }); },
  };
});
