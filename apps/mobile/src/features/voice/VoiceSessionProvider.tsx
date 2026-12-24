import { router } from 'expo-router';
import { createContext, useContext, useRef, type ReactNode } from 'react';

import { VoiceCaptureOverlay } from '../../components/VoiceCaptureOverlay';
import { useVoiceCapture } from './useVoiceCapture';
import { buildManualEntryRecoveryParams } from './voiceRecovery';

type Capture = ReturnType<typeof useVoiceCapture>;
type VoiceControls = Pick<Capture, 'phase' | 'setGestureMode' | 'endHold' | 'dismissOverlay'> & {
  startHold: (month: string) => Promise<void>;
};
const VoiceSession = createContext<VoiceControls | null>(null);

export function useVoiceSession() {
  const voice = useContext(VoiceSession);
  if (!voice) throw new Error('Missing VoiceSessionProvider');
  return voice;
}

/** One native recorder, transport and recovery overlay across all routes. */
export function VoiceSessionProvider({ children }: { children: ReactNode }) {
  const voice = useVoiceCapture();
  const sourceMonth = useRef('');
  const controls: VoiceControls = {
    phase: voice.phase, endHold: voice.endHold, dismissOverlay: voice.dismissOverlay,
    setGestureMode: voice.setGestureMode,
    startHold(month) {
      sourceMonth.current = month;
      return voice.startHold();
    },
  };
  const manual = () => {
    const params = { ...buildManualEntryRecoveryParams(voice.transcript), viewMonth: sourceMonth.current };
    voice.dismissOverlay();
    requestAnimationFrame(() => router.push({ pathname: '/entry', params }));
  };
  return (
    <VoiceSession.Provider value={controls}>
      {children}
      <VoiceCaptureOverlay
        phase={voice.phase} transcript={voice.transcript} error={voice.error} recovery={voice.recovery}
        cancelArmed={voice.cancelArmed} manualArmed={voice.manualArmed} audioLevel={voice.audioLevel}
        onAllowMicrophone={() => void voice.allowMicrophone()} onRetry={voice.retryVoiceRecovery}
        onManualFallback={manual} onDismiss={voice.dismissOverlay}
      />
    </VoiceSession.Provider>
  );
}
