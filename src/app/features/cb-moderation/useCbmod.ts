// Shared, cached state of the Connect Bern moderation service for the logged-in account:
//   access  – 'allowed' only after the server answered /groups with 200 (403 → 'forbidden' → hidden)
//   groups  – the CB group room ids + names
// One fetch per app start (+ every hour); the last good answer is kept in localStorage so the
// controls are there immediately after a reload. All components read it via useSyncExternalStore.

import { useEffect, useSyncExternalStore } from 'react';
import type { MatrixClient } from 'matrix-js-sdk';
import { accessFromStatus, groupSet } from './cbmodCore';
import type { CbAccess, CbGroup } from './cbmodCore';
import { CbmodError, fetchCbGroups } from './cbmodApi';

export type CbmodState = {
  access: CbAccess;
  groups: CbGroup[];
  groupIds: Set<string>;
  names: Map<string, string>;
  alertRoomId?: string;
};

const REFRESH_MS = 60 * 60 * 1000;
const RETRY_MS = 5 * 60 * 1000;

const empty: CbmodState = {
  access: 'unknown',
  groups: [],
  groupIds: new Set(),
  names: new Map(),
};

const make = (access: CbAccess, groups: CbGroup[], alertRoomId?: string): CbmodState => ({
  access,
  groups,
  alertRoomId,
  groupIds: groupSet(groups),
  names: new Map(groups.map((g) => [g.roomId, g.name])),
});

type Store = {
  get: () => CbmodState;
  subscribe: (l: () => void) => () => void;
  refresh: () => void;
};

const stores = new WeakMap<MatrixClient, Store>();

const cacheKey = (mx: MatrixClient) => `cbmod.groups.v1.${mx.getUserId() ?? ''}`;

const readCache = (mx: MatrixClient): CbmodState | undefined => {
  try {
    const raw = localStorage.getItem(cacheKey(mx));
    if (!raw) return undefined;
    const c = JSON.parse(raw) as { access?: CbAccess; groups?: CbGroup[]; alertRoomId?: string };
    if (c.access === 'allowed' && Array.isArray(c.groups))
      return make('allowed', c.groups, c.alertRoomId);
    if (c.access === 'forbidden') return make('forbidden', []);
  } catch {
    /* no cache */
  }
  return undefined;
};

const writeCache = (mx: MatrixClient, s: CbmodState) => {
  try {
    localStorage.setItem(
      cacheKey(mx),
      JSON.stringify({ access: s.access, groups: s.groups, alertRoomId: s.alertRoomId })
    );
  } catch {
    /* ignore */
  }
};

export const getCbmodStore = (mx: MatrixClient): Store => {
  const existing = stores.get(mx);
  if (existing) return existing;
  const listeners = new Set<() => void>();
  let state: CbmodState = readCache(mx) ?? empty;
  let inflight = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const set = (next: CbmodState) => {
    state = next;
    listeners.forEach((l) => l());
  };
  let refreshLater: () => void = () => undefined;
  const schedule = (ms: number) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => refreshLater(), ms);
    // (node unit tests: do not keep the process alive)
    (timer as unknown as { unref?: () => void }).unref?.();
  };
  const store: Store = {
    get: () => state,
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    refresh: () => {
      if (inflight) return;
      inflight = true;
      fetchCbGroups(mx)
        .then(({ groups, alertRoomId }) => {
          const next = make('allowed', groups, alertRoomId);
          writeCache(mx, next);
          set(next);
          schedule(REFRESH_MS);
        })
        .catch((e: unknown) => {
          const status = e instanceof CbmodError ? e.status : 0;
          const access = accessFromStatus(status);
          if (access === 'forbidden') {
            const next = make('forbidden', []);
            writeCache(mx, next);
            set(next);
            schedule(REFRESH_MS);
          } else {
            // server down / not deployed yet: keep the last good answer, try again later
            if (state.access === 'unknown') set(make('error', []));
            schedule(RETRY_MS);
          }
        })
        .finally(() => {
          inflight = false;
        });
    },
  };
  refreshLater = store.refresh;
  stores.set(mx, store);
  store.refresh();
  return store;
};

export const useCbmod = (mx: MatrixClient): CbmodState => {
  const store = getCbmodStore(mx);
  return useSyncExternalStore(store.subscribe, store.get);
};

/** Mount once (ClientNonUIFeatures) so the groups are fetched at start-up. */
export const useCbmodBootstrap = (mx: MatrixClient) => {
  useEffect(() => {
    getCbmodStore(mx);
  }, [mx]);
};
