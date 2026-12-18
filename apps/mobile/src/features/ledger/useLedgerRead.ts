import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';

import { withFreshDatabase } from '../../db/freshDatabase';
import { LEDGER_PAGE_SIZE, readLedgerSnapshot, type LedgerPage, type LedgerPageRequest } from '../../db/ledgerReadRepository';
import type { AppDatabase } from '../../db/DatabaseProvider';
import { useDatabaseRefresh } from '../../db/useDatabaseRefresh';

interface LedgerSnapshot<Info> extends LedgerPage {
  info: Info;
}

interface ReadState<Info> {
  key: string;
  snapshot: LedgerSnapshot<Info> | null;
  lastInfo: Info | undefined;
  phase: 'refreshing' | 'loadingMore' | 'idle';
  error: string | null;
  pageError: string | null;
}

type PageReader<Info> = (
  db: AppDatabase,
  request: LedgerPageRequest,
  previousInfo?: Info,
) => Promise<LedgerSnapshot<Info>>;

export function useLedgerRead<Info>(key: string | null, read: PageReader<Info>, pageSize = LEDGER_PAGE_SIZE) {
  const [state, setState] = useState<ReadState<Info> | null>(null);
  const latestSnapshot = useRef<{ key: string; value: LedgerSnapshot<Info> } | null>(null);
  const pending = useRef<AbortController | null>(null);
  const focused = useRef(false);

  const cancel = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
  }, []);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    return () => {
      focused.current = false;
      cancel();
    };
  }, [cancel]));

  const run = useCallback((append: boolean) => {
    if (key === null || !focused.current) return;
    const snapshot = latestSnapshot.current?.key === key ? latestSnapshot.current.value : null;
    const cursor = append ? snapshot?.nextCursor : null;
    if (append && (!cursor || pending.current)) return;

    cancel();
    const controller = new AbortController();
    pending.current = controller;
    const limit = append ? pageSize : Math.max(pageSize, snapshot?.rows.length ?? 0);
    const nextState: ReadState<Info> = {
      key,
      snapshot,
      lastInfo: latestSnapshot.current?.value.info,
      phase: append ? 'loadingMore' : 'refreshing',
      error: null,
      pageError: null,
    };
    setState(nextState);

    void withFreshDatabase((fresh) => {
      const request = { cursor, limit, signal: controller.signal };
      return readLedgerSnapshot(fresh.$client, () => read(fresh, request, snapshot?.info), controller.signal);
    }, controller.signal).then((page) => {
      if (!page || controller.signal.aborted) return;
      if (append && snapshot) {
        const shownIds = new Set(snapshot.rows.map((row) => row.id));
        page = { ...page, rows: [...snapshot.rows, ...page.rows.filter((row) => !shownIds.has(row.id))] };
      }
      latestSnapshot.current = { key, value: page };
      setState({ ...nextState, snapshot: page, lastInfo: page.info, phase: 'idle' });
    }).catch((caught: unknown) => {
      if (controller.signal.aborted) return;
      const message = caught instanceof Error ? caught.message : '账单读取失败';
      setState({ ...nextState, phase: 'idle', error: append ? null : message, pageError: append ? message : null });
    }).finally(() => {
      if (pending.current === controller) pending.current = null;
    });
  }, [cancel, key, pageSize, read]);

  useEffect(() => cancel, [cancel, run]);

  const refresh = useCallback(() => run(false), [run]);
  const loadMore = useCallback(() => run(true), [run]);
  useDatabaseRefresh(refresh);

  const current = state?.key === key ? state : null;
  return {
    snapshot: current?.snapshot ?? null,
    lastInfo: state?.lastInfo,
    loading: key !== null && !current?.snapshot && !current?.error,
    refreshing: current?.phase === 'refreshing',
    loadingMore: current?.phase === 'loadingMore',
    error: current?.error ?? null,
    pageError: current?.pageError ?? null,
    refresh,
    loadMore,
  };
}
