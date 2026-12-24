import { beforeEach, describe, expect, it, vi } from 'vitest';

const boundary = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  id: vi.fn(),
  fetch: vi.fn(),
}));
vi.mock('expo-secure-store', () => ({ getItemAsync: boundary.get, setItemAsync: boundary.set }));
vi.mock('expo/fetch', () => ({ fetch: boundary.fetch }));
vi.mock('expo-constants', () => ({ default: { expoConfig: { version: 'test' } } }));
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('../config/env', () => ({ API_BASE_URL: 'https://example.invalid' }));
vi.mock('./installationId', () => ({ getInstallationId: boundary.id }));

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  boundary.get.mockResolvedValue(null);
  boundary.set.mockResolvedValue(undefined);
  boundary.id.mockResolvedValue('test');
  boundary.fetch.mockResolvedValue({});
});

describe('anonymous analytics preferences', () => {
  it('keeps an opt-out across launches without looking up the installation', async () => {
    boundary.get.mockResolvedValue('false');
    const service = await import('./analytics');
    service.trackAnalyticsEvent('app_opened');
    expect(await service.isAnalyticsEnabled()).toBe(false);
    await settle();
    expect(boundary.id).not.toHaveBeenCalled();
    expect(boundary.fetch).not.toHaveBeenCalled();
  });

  it('pauses on read errors until an explicit retry, without replaying missed events', async () => {
    boundary.get.mockRejectedValueOnce(new Error()).mockResolvedValueOnce('true');
    const service = await import('./analytics');
    service.trackAnalyticsEvent('app_opened');
    expect(await service.isAnalyticsEnabled()).toBe(false);
    expect(service.useAnalyticsPreference.getState().status).toBe('read-error');
    service.trackAnalyticsEvent('settings_opened');
    await settle();
    expect(boundary.get).toHaveBeenCalledTimes(1);
    await service.loadAnalyticsPreference(true);
    expect(await service.isAnalyticsEnabled()).toBe(true);
    expect(boundary.fetch).not.toHaveBeenCalled();
  });

  it('does not treat corrupted preferences as a fresh install', async () => {
    boundary.get.mockResolvedValue('unknown');
    const service = await import('./analytics');
    expect(await service.isAnalyticsEnabled()).toBe(false);
  });

  it('ignores an obsolete read after opt-out', async () => {
    let resolve!: (value: string) => void;
    boundary.get.mockReturnValueOnce(new Promise<string>(done => { resolve = done; }));
    const service = await import('./analytics');
    const reading = service.isAnalyticsEnabled();
    await service.setAnalyticsEnabled(false);
    resolve('true');
    expect(await reading).toBe(false);
    expect(service.useAnalyticsPreference.getState()).toEqual({ enabled: false, status: 'ready' });
  });

  it('drops an event even if the user opts back in during the id lookup', async () => {
    let resolve!: (value: string) => void;
    boundary.id.mockReturnValueOnce(new Promise<string>(done => { resolve = done; }));
    const service = await import('./analytics');
    service.trackAnalyticsEvent('app_opened');
    await settle();
    expect(boundary.id).toHaveBeenCalledOnce();
    await service.setAnalyticsEnabled(false);
    await service.setAnalyticsEnabled(true);
    resolve('test');
    await settle();
    expect(boundary.fetch).not.toHaveBeenCalled();
    service.trackAnalyticsEvent('settings_opened');
    await settle();
    expect(boundary.fetch).toHaveBeenCalledOnce();
  });

  it.each([true, false])('stays paused after a failed write of %s and allows retry', async enabled => {
    boundary.set.mockRejectedValueOnce(new Error());
    const service = await import('./analytics');
    await service.setAnalyticsEnabled(enabled);
    expect(service.useAnalyticsPreference.getState()).toEqual({
      enabled: false, status: enabled ? 'enable-error' : 'disable-error',
    });
    service.trackAnalyticsEvent('app_opened');
    await settle();
    expect(boundary.fetch).not.toHaveBeenCalled();
    await service.setAnalyticsEnabled(enabled);
    expect(await service.isAnalyticsEnabled()).toBe(enabled);
  });

  it('serializes writes and never opts in while a save is pending', async () => {
    let resolve!: () => void;
    boundary.set.mockReturnValueOnce(new Promise<void>(done => { resolve = done; }));
    const service = await import('./analytics');
    const on = service.setAnalyticsEnabled(true);
    expect(await service.isAnalyticsEnabled()).toBe(false);
    const off = service.setAnalyticsEnabled(false);
    expect(boundary.set).toHaveBeenCalledOnce();
    resolve();
    await Promise.all([on, off]);
    expect(boundary.set.mock.calls.map(args => args[1])).toEqual(['true', 'false']);
    expect(await service.isAnalyticsEnabled()).toBe(false);
  });
});
