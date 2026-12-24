import { completeVoiceDraft } from '@shengzhang/domain';
import {
  getRecordingPermissionsAsync,
  requestRecordingPermissionsAsync,
  useAudioStream,
  type AudioStreamBuffer,
} from 'expo-audio';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, AppState } from 'react-native';

import { listCategories } from '../../db/categoryRepository';
import { useDatabase } from '../../db/DatabaseProvider';
import { trackAnalyticsEvent } from '../../services/analytics';
import { createVoiceOperationId, getVoiceStreamUrl, parseVoiceTranscript } from '../../services/voiceApi';
import { useVoiceResultStore } from '../../stores/voiceResultStore';
import { createRecordingTransport } from './recordingTransport';
import { pcm16Level } from './audioChunks';
import type { VoiceGestureMode } from './gesture';
import {
  requiresPermissionExplanation,
  resolveVoicePermissionAction,
  type VoicePermissionStatus,
} from './permissionFlow';
import { IncompleteVoiceBatch, resolveVoiceDraftEntries } from './voiceMapping';
import {
  resolveVoiceRecoveryAttempt,
  VoiceParseError,
  type VoiceRecoveryAttempt,
  type VoiceRecoveryStage,
} from './voiceRecovery';

export type VoiceCapturePhase =
  | 'idle'
  | 'requesting'
  | 'permission-intro'
  | 'permission-ready'
  | 'recording'
  | 'processing'
  | 'error';

const MIN_RECORDING_MS = 300;
const MAX_RECORDING_MS = 30_000;
const PARSE_TIMEOUT_MS = 14_000;
const LEVEL_UPDATE_MS = 70;

type FailureReason = 'permission' | 'connection' | 'timeout' | 'provider' | 'too_short' | 'unknown';

export function useVoiceCapture() {
  const db = useDatabase();
  const [phase, setPhase] = useState<VoiceCapturePhase>('idle');
  const [transcript, setTranscript] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [cancelArmed, setCancelArmed] = useState(false);
  const [manualArmed, setManualArmed] = useState(false);
  const [recovery, setRecovery] = useState<VoiceRecoveryAttempt | null>(null);
  const [audioLevel] = useState(() => new Animated.Value(0));

  const phaseRef = useRef<VoiceCapturePhase>('idle');
  const mountedRef = useRef(true);
  const recordingRef = useRef(false);
  const finishingRef = useRef(false);
  const sessionRef = useRef(0);
  const startingRecorderRef = useRef(false);
  const releasedRef = useRef(false);
  const gestureRef = useRef<VoiceGestureMode>('idle');
  const transcriptRef = useRef('');
  const transportRef = useRef<ReturnType<typeof createRecordingTransport> | null>(null);
  const parseController = useRef<AbortController | null>(null);
  const operationId = useRef<string | null>(null);
  const releasedAt = useRef<number | null>(null);
  const recordingStartedAtRef = useRef(0);
  const lastLevelUpdateAtRef = useRef(0);
  const maxDurationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const updatePhase = useCallback((next: VoiceCapturePhase) => {
    phaseRef.current = next;
    if (mountedRef.current) setPhase(next);
  }, []);

  const closeSocket = useCallback(() => {
    transportRef.current?.close();
    transportRef.current = null;
  }, []);

  const resetCaptureState = useCallback((clearTranscript = true) => {
    recordingRef.current = false;
    finishingRef.current = false;
    if (clearTranscript) transcriptRef.current = '';
    if (maxDurationTimerRef.current) {
      clearTimeout(maxDurationTimerRef.current);
      maxDurationTimerRef.current = null;
    }
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    if (mountedRef.current) {
      if (clearTranscript) setTranscript('');
      setCancelArmed(false);
      setManualArmed(false);
      setRecovery(null);
      audioLevel.setValue(0);
    }
  }, [audioLevel]);

  const showError = useCallback(
    (
      message: string,
      {
        stage = 'recognition',
        transcript: retainedTranscript = transcriptRef.current,
        exhausted = false,
        reason = 'unknown',
      }: {
        stage?: VoiceRecoveryStage;
        exhausted?: boolean;
        reason?: FailureReason;
        transcript?: string;
      } = {},
    ) => {
      const attempt = resolveVoiceRecoveryAttempt({
        stage,
        transcript: retainedTranscript,
      });
      trackAnalyticsEvent('voice_failed', { reason });
      updatePhase('error');
      setError(message);
      setRecovery(exhausted ? { ...attempt, kind: 'manual' } : attempt);
      transcriptRef.current = attempt.transcript;
      if (mountedRef.current) setTranscript(attempt.transcript);
      audioLevel.setValue(0);
      if (noticeTimerRef.current) {
        clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
    },
    [audioLevel, updatePhase],
  );

  const onBuffer = useCallback(
    (buffer: AudioStreamBuffer) => {
      if (!recordingRef.current && !startingRecorderRef.current) return;
      const samples = new Int16Array(buffer.data);
      const now = Date.now();
      if (now - lastLevelUpdateAtRef.current >= LEVEL_UPDATE_MS) {
        lastLevelUpdateAtRef.current = now;
        audioLevel.setValue(pcm16Level(samples));
      }
      transportRef.current?.push(buffer.data);
    },
    [audioLevel],
  );

  const { stream } = useAudioStream({
    sampleRate: 16_000,
    channels: 1,
    encoding: 'int16',
    onBuffer,
  });

  const stopRecorder = useCallback(() => {
    recordingRef.current = false;
    stream.stop();
    if (maxDurationTimerRef.current) {
      clearTimeout(maxDurationTimerRef.current);
      maxDurationTimerRef.current = null;
    }
  }, [stream]);

  const processTranscript = useCallback(
    async (finalTranscript: string) => {
      const session = sessionRef.current;
      const final = performance.now();
      const released = releasedAt.current;
      releasedAt.current = null;
      const normalizedTranscript = finalTranscript.trim();
      transcriptRef.current = normalizedTranscript;
      if (mountedRef.current) setTranscript(normalizedTranscript);
      updatePhase('processing');
      setError(null);
      setRecovery(null);

      const controller = new AbortController();
      parseController.current = controller;
      const timeout = setTimeout(() => controller.abort(), PARSE_TIMEOUT_MS);
      try {
        const categories = listCategories(db);
        operationId.current ??= createVoiceOperationId();
        const response = await Promise.race([
          parseVoiceTranscript(normalizedTranscript, categories, controller.signal, operationId.current),
          new Promise<never>((_, reject) => {
            controller.signal.addEventListener('abort', () => reject(new VoiceParseError('VOICE_PROVIDER_TIMEOUT')), { once: true });
          }),
        ]);
        if (session !== sessionRef.current) return;
        if (controller.signal.aborted) throw new VoiceParseError('VOICE_PROVIDER_TIMEOUT');
        const parsed = performance.now();
        if (response.transcript.trim() !== normalizedTranscript) throw new IncompleteVoiceBatch('识别文字不一致，这次没有入账，请重新说一次。');
        const draftEntries = resolveVoiceDraftEntries(response, categories);
        const completed = completeVoiceDraft(draftEntries, {});
        trackAnalyticsEvent('voice_completed', { entryCount: draftEntries.length, durationMs: response.latencyMs });
        if (completed.ok) {
          useVoiceResultStore.getState().setResult({
            requestId: response.requestId,
            transcript: response.transcript,
            entries: completed.entries,
          }, db, released === null ? undefined : { released, final, parsed });
        } else if (completed.reason === 'missing' || draftEntries.some(entry => entry.verifyType)) {
          // Never guess a missing amount and never drop the entries that were heard:
          // hold the whole batch and let the user fill in the gap.
          useVoiceResultStore.getState().setPending({
            requestId: response.requestId,
            transcript: response.transcript,
            entries: draftEntries,
          });
        } else {
          throw new Error('语音结果里的金额不正确，请改为手动记账');
        }
        closeSocket();
        resetCaptureState();
        updatePhase('idle');
      } catch (caught) {
        if (session !== sessionRef.current) return;
        closeSocket();
        resetCaptureState(false);
        const message = controller.signal.aborted
          ? '整理超时，已保留听到的内容。'
          : caught instanceof VoiceParseError || caught instanceof IncompleteVoiceBatch ? caught.message
            : '这次没有记入账本，请检查网络和分类后重试。';
        showError(message, {
          stage: caught instanceof IncompleteVoiceBatch ? 'recognition' : 'structuring',
          transcript: normalizedTranscript,
          exhausted: caught instanceof VoiceParseError && caught.exhausted,
          reason: controller.signal.aborted ? 'timeout'
            : caught instanceof VoiceParseError ? caught.reason : caught instanceof TypeError ? 'connection' : 'unknown',
        });
      } finally {
        clearTimeout(timeout);
        if (parseController.current === controller) parseController.current = null;
      }
    },
    [closeSocket, db, resetCaptureState, showError, updatePhase],
  );

  const finishRecording = useCallback(
    (cancelled: boolean) => {
      if (finishingRef.current || !recordingRef.current) return;
      finishingRef.current = true;
      releasedAt.current = cancelled ? null : performance.now();
      const duration = Date.now() - recordingStartedAtRef.current;
      stopRecorder();

      if (cancelled) {
        closeSocket();
        resetCaptureState();
        updatePhase('idle');
        trackAnalyticsEvent('voice_cancelled', { reason: 'cancelled' });
        return;
      }

      if (duration < MIN_RECORDING_MS) {
        closeSocket();
        resetCaptureState();
        showError('录音太短。请按住记账按钮，说完金额再松手。', { reason: 'too_short' });
        return;
      }

      updatePhase('processing');
      transportRef.current?.release();
    },
    [closeSocket, resetCaptureState, showError, stopRecorder, updatePhase],
  );

  const startHold = useCallback(async () => {
    if (phaseRef.current === 'requesting' || phaseRef.current === 'recording') return;
    if (phaseRef.current === 'processing') return;
    // A batch is waiting for its missing amount: finish or abandon it before recording again.
    const { pending, receipt } = useVoiceResultStore.getState();
    if (pending || receipt) return;
    releasedAt.current = null;
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    if (startingRecorderRef.current) return;
    const session = ++sessionRef.current;
    operationId.current = null;
    releasedRef.current = false;
    gestureRef.current = 'idle';
    finishingRef.current = false;
    transcriptRef.current = '';
    setTranscript('');
    setError(null);
    setRecovery(null);
    setCancelArmed(false);
    setManualArmed(false);
    audioLevel.setValue(0);
    updatePhase('requesting');

    try {
      const existing = await getRecordingPermissionsAsync();
      if (session !== sessionRef.current) return;
      if (requiresPermissionExplanation(existing.status as VoicePermissionStatus)) {
        updatePhase('permission-intro');
        return;
      }
      const permission = existing.granted ? existing : await requestRecordingPermissionsAsync();
      if (session !== sessionRef.current) return;
      const permissionAction = resolveVoicePermissionAction({
        hadPermissionBeforeRequest: existing.granted,
        permissionGranted: permission.granted,
      });
      if (permissionAction === 'permission-denied') {
        showError('请允许声账使用麦克风，或改用手动记账。', { reason: 'permission' });
        return;
      }
      if (permissionAction === 'show-ready-notice') {
        updatePhase('permission-ready');
        noticeTimerRef.current = setTimeout(() => {
          if (phaseRef.current === 'permission-ready') updatePhase('idle');
        }, 3200);
        return;
      }

      if (releasedRef.current) {
        showError('录音太短。请按住记账按钮，说完金额再松手。', { reason: 'too_short' });
        return;
      }
      // Permission is already granted. Capture and connect independently so a
      // short utterance can finish before the first network round trip.
      transportRef.current = createRecordingTransport(getVoiceStreamUrl(), {
        partial(text) {
          if (session !== sessionRef.current) return;
          transcriptRef.current = text;
          if (mountedRef.current) setTranscript(text);
        },
        final(text) {
          if (session !== sessionRef.current) return;
          closeSocket();
          if (!text) {
            resetCaptureState();
            updatePhase('idle');
            trackAnalyticsEvent('voice_cancelled', { reason: 'empty' });
            return;
          }
          void processTranscript(text);
        },
        failed(message, reason) {
          if (session !== sessionRef.current) return;
          sessionRef.current++;
          if (recordingRef.current) stopRecorder();
          closeSocket();
          resetCaptureState(false);
          showError(message, { reason });
        },
      });

      startingRecorderRef.current = true;
      try {
        await stream.start();
      } finally {
        startingRecorderRef.current = false;
      }
      // Native startup can complete after the user has already switched to manual entry.
      if (session !== sessionRef.current) {
        if (mountedRef.current) stream.stop();
        return;
      }
      recordingRef.current = true;
      recordingStartedAtRef.current = Date.now();
      updatePhase('recording');
      trackAnalyticsEvent('voice_started');
      if (releasedRef.current) {
        void finishRecording(false);
        return;
      }
      maxDurationTimerRef.current = setTimeout(() => {
        // Read the current gesture, not the state captured at microphone startup.
        // A right swipe opens the manual form on release in BottomDock.
        if (session === sessionRef.current) void finishRecording(gestureRef.current !== 'idle');
      }, MAX_RECORDING_MS);
    } catch (caught) {
      if (session !== sessionRef.current) return;
      closeSocket();
      const retainedTranscript = transcriptRef.current;
      resetCaptureState(false);
      showError(caught instanceof Error ? caught.message : '录音没有启动', {
        stage: 'recognition',
        transcript: retainedTranscript,
      });
    }
  }, [
    audioLevel,
    closeSocket,
    processTranscript,
    stopRecorder,
    finishRecording,
    resetCaptureState,
    showError,
    stream,
    updatePhase,
  ]);

  const allowMicrophone = useCallback(async () => {
    const session = ++sessionRef.current;
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    updatePhase('requesting');
    try {
      const permission = await requestRecordingPermissionsAsync();
      if (session !== sessionRef.current) return;
      if (!permission.granted) {
        showError('请允许声账使用麦克风，或改用手动记账。', { reason: 'permission' });
        return;
      }
      updatePhase('permission-ready');
      noticeTimerRef.current = setTimeout(() => {
        if (phaseRef.current === 'permission-ready') updatePhase('idle');
      }, 3200);
    } catch (caught) {
      if (session === sessionRef.current) showError(caught instanceof Error ? caught.message : '麦克风没有准备好');
    }
  }, [showError, updatePhase]);

  const setGestureMode = useCallback((mode: VoiceGestureMode) => {
    gestureRef.current = mode;
    setCancelArmed(mode === 'cancel');
    setManualArmed(mode === 'manual');
  }, []);

  const dismissOverlay = useCallback(() => {
    if (phaseRef.current === 'processing') {
      trackAnalyticsEvent('voice_cancelled', { reason: 'cancelled' });
    }
    sessionRef.current++;
    parseController.current?.abort();
    if (recordingRef.current) stopRecorder();
    closeSocket();
    resetCaptureState();
    updatePhase('idle');
  }, [closeSocket, resetCaptureState, stopRecorder, updatePhase]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'background') return;
      if (phaseRef.current === 'recording' || phaseRef.current === 'requesting') {
        trackAnalyticsEvent('voice_cancelled', { reason: 'cancelled' });
        dismissOverlay();
      } else if (phaseRef.current === 'processing') {
        dismissOverlay();
      }
    });
    return () => subscription.remove();
  }, [dismissOverlay]);

  const endHold = useCallback(
    (cancelled: boolean) => {
      if (phaseRef.current === 'requesting') {
        if (cancelled) {
          dismissOverlay();
          trackAnalyticsEvent('voice_cancelled', { reason: 'cancelled' });
        } else {
          releasedRef.current = true;
        }
        return;
      }
      if (phaseRef.current !== 'recording') return;
      setGestureMode('idle');
      void finishRecording(cancelled);
    },
    [dismissOverlay, finishRecording, setGestureMode],
  );

  const retryVoiceRecovery = useCallback(() => {
    if (phaseRef.current !== 'error' || !recovery) return;
    if (recovery.kind === 'reparse' && recovery.transcript) {
      void processTranscript(recovery.transcript);
      return;
    }
    dismissOverlay();
  }, [dismissOverlay, processTranscript, recovery]);

  useEffect(() => {
    mountedRef.current = true;
    const sessions = sessionRef;
    const requests = parseController;
    return () => {
      sessions.current++;
      requests.current?.abort();
      mountedRef.current = false;
      stream.stop();
      closeSocket();
      if (maxDurationTimerRef.current) clearTimeout(maxDurationTimerRef.current);
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, [closeSocket, stream]);

  return {
    phase,
    transcript,
    error,
    recovery,
    cancelArmed,
    manualArmed,
    audioLevel,
    startHold,
    allowMicrophone,
    setGestureMode,
    endHold,
    retryVoiceRecovery,
    dismissOverlay,
  };
}
