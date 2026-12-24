import type { FeedbackType, VoiceSaveErrorCode } from '@shengzhang/contracts';
import Constants from 'expo-constants';
import { fetch } from 'expo/fetch';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { create } from 'zustand';

import { API_BASE_URL } from '../config/env';
import { getInstallationId } from './installationId';

export type AnalyticsEventName =
  | 'app_opened'
  | 'app_backgrounded'
  | 'voice_started'
  | 'voice_completed'
  | 'voice_saved'
  | 'voice_auto_saved'
  | 'voice_result_visible'
  | 'voice_undone'
  | 'voice_cancelled'
  | 'voice_failed'
  | 'manual_entry_opened'
  | 'manual_transaction_created'
  | 'quick_capture_saved'
  | 'transaction_updated'
  | 'transaction_deleted'
  | 'stats_opened'
  | 'monthly_review_opened'
  | 'monthly_review_previewed'
  | 'monthly_review_share_opened'
  | 'monthly_review_share_failed'
  | 'ledger_search_opened'
  | 'ledger_search_applied'
  | 'categories_opened'
  | 'settings_opened'
  | 'data_safety_opened'
  | 'data_backup_exported'
  | 'data_backup_restored'
  | 'data_csv_exported'
  | 'local_ledger_cleared'
  | 'feedback_opened'
  | 'feedback_submitted'
  | 'feedback_failed';

type AnalyticsProperties = {
  entryCount?: number;
  durationMs?: number;
  finalMs?: number;
  parsedMs?: number;
  filterCount?: number;
  feedbackType?: FeedbackType;
  errorCode?: VoiceSaveErrorCode;
  reason?:
    | 'cancelled'
    | 'permission'
    | 'connection'
    | 'timeout'
    | 'empty'
    | 'too_short'
    | 'provider'
    | 'save_failed'
    | 'unknown'
    | 'share_failed';
};

const PREFERENCE_KEY = 'shengzhang.analytics-enabled';
const BUILD_DEFAULT =
  process.env.EXPO_PUBLIC_ANALYTICS_ENABLED !== 'false';
type PreferenceStatus = 'reading' | 'saving' | 'ready' | 'read-error' | 'enable-error' | 'disable-error' | 'unavailable';
export const useAnalyticsPreference = create<{ enabled: boolean; status: PreferenceStatus }>(() => ({
  enabled: false,
  status: BUILD_DEFAULT ? 'reading' : 'unavailable',
}));
let reading: Promise<void> | undefined;
let writing = Promise.resolve();
let revision = 0;
let appOpenedTracked = false;

export function loadAnalyticsPreference(retry = false) {
  const { status } = useAnalyticsPreference.getState();
  if (status === 'read-error' && retry) {
    reading = undefined;
    useAnalyticsPreference.setState({ status: 'reading' });
  } else if (status !== 'reading') return;
  const start = revision;
  reading ??= (async () => {
    try {
      const stored = await SecureStore.getItemAsync(PREFERENCE_KEY);
      if (stored !== null && stored !== 'true' && stored !== 'false') throw new Error();
      if (start === revision) useAnalyticsPreference.setState({ enabled: stored !== 'false', status: 'ready' });
    } catch {
      if (start === revision) useAnalyticsPreference.setState({ enabled: false, status: 'read-error' });
    }
  })();
  return reading;
}

export async function isAnalyticsEnabled(): Promise<boolean> {
  await loadAnalyticsPreference();
  return useAnalyticsPreference.getState().enabled;
}

export function setAnalyticsEnabled(enabled: boolean): Promise<void> {
  if (!BUILD_DEFAULT) return Promise.resolve();
  const start = ++revision;
  // Stop immediately on opt-out, and never opt in before the setting is durable.
  useAnalyticsPreference.setState({ enabled: false, status: 'saving' });
  writing = writing.then(async () => {
    try {
      await SecureStore.setItemAsync(PREFERENCE_KEY, String(enabled));
      if (start === revision) useAnalyticsPreference.setState({ enabled, status: 'ready' });
    } catch {
      if (start === revision) useAnalyticsPreference.setState({
        enabled: false, status: enabled ? 'enable-error' : 'disable-error',
      });
    }
  });
  return writing;
}

async function sendEvent(name: AnalyticsEventName, properties: AnalyticsProperties) {
  try {
    const start = revision;
    if (!(await isAnalyticsEnabled()) || start !== revision) return;
    const anonymousId = await getInstallationId();
    if (start !== revision || !useAnalyticsPreference.getState().enabled) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2500);
    try {
      await fetch(`${API_BASE_URL}/v1/analytics/events`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
        body: JSON.stringify({
          anonymousId,
          events: [
            {
              name,
              occurredAt: new Date().toISOString(),
              properties: {
                ...properties,
                platform: Platform.OS === 'ios' ? 'ios' : 'android',
                appVersion: Constants.expoConfig?.version ?? '0.1.0',
              },
            },
          ],
        }),
      });
    } finally {
      clearTimeout(timeout);
    }
  } catch {
    // Analytics must never interrupt bookkeeping or surface network errors.
  }
}

export function trackAnalyticsEvent(
  name: AnalyticsEventName,
  properties: AnalyticsProperties = {},
) {
  void sendEvent(name, properties);
}

export function trackAppOpenedOnce() {
  if (appOpenedTracked) return;
  appOpenedTracked = true;
  trackAnalyticsEvent('app_opened');
}
