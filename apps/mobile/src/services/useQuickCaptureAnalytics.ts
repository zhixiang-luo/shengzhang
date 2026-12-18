import { addScreenBillSavedListener } from '@shengzhang/screen-capture';
import { useEffect } from 'react';

import { trackAnalyticsEvent } from './analytics';

/**
 * Native overlay saves do not pass through the React Native confirmation
 * screen. Register one process-level listener so every successful overlay
 * save is counted without duplicating subscriptions from ledger screens.
 */
export function useQuickCaptureAnalytics(): void {
  useEffect(() => {
    const subscription = addScreenBillSavedListener(() => {
      trackAnalyticsEvent('quick_capture_saved', { entryCount: 1 });
    });
    return () => subscription.remove();
  }, []);
}
