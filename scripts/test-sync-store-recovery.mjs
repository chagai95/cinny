#!/usr/bin/env node
/**
 * A damaged saved copy of the chats must never stop the app from opening.
 *
 * Regression test for 2026-12-09: "Failed to load. Cannot read properties of
 * null (reading 'nextBatch')". Chrome hands a damaged IndexedDB record back as
 * `null`; matrix-js-sdk's `LocalIndexedDBStoreBackend.init()` then reads
 * `syncData.nextBatch` and the store start-up throws, every time.
 *
 * The failing start is the REAL SDK code (its `init()` with the record read
 * stubbed to return what Chrome returns); the recovery is the real
 * `openSyncStoreWithRecovery` / `deleteSyncStoreDb` from the app.
 *
 *   npm run test:sync-store-recovery
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LocalIndexedDBStoreBackend } from 'matrix-js-sdk/lib/store/indexeddb-local-backend.js';
import {
  deleteSyncStoreDb,
  openSyncStoreWithRecovery,
  SYNC_STORE_IDB_NAME,
} from '../src/client/sync-store-recovery.ts';

const NULL_ERROR = /Cannot read properties of null \(reading 'nextBatch'\)/;

/** One "browser": the saved record is either damaged (null), absent ({}), or fine. */
const makeBrowser = (record) => {
  const state = { record, deleted: 0, opens: [] };
  const startStore = async () => {
    // the real SDK start-up with the record read stubbed
    const backend = new LocalIndexedDBStoreBackend({}, 'web-sync-store');
    backend.loadAccountData = async () => [];
    backend.loadSyncData = async () => state.record;
    await backend.init();
    return backend;
  };
  return { state, startStore };
};

test('the SDK itself throws the reported error on a damaged (null) record', async () => {
  const { startStore } = makeBrowser(null);
  await assert.rejects(startStore(), NULL_ERROR);
});

test('the SDK starts on an empty store (what a reset leaves)', async () => {
  const { startStore } = makeBrowser({});
  await startStore();
});

test('damaged record: dropped once, then the app opens (worker first)', async () => {
  const { state, startStore } = makeBrowser(null);
  const steps = [];
  const result = await openSyncStoreWithRecovery({
    open: async (useWorker) => {
      state.opens.push(useWorker ? 'worker' : 'main');
      return startStore();
    },
    reset: async (because) => {
      assert.match(String(because), NULL_ERROR);
      state.deleted += 1;
      state.record = {}; // deleteDatabase → the SDK sees an empty store
    },
    log: (step) => steps.push(step),
  });
  assert.equal(result.reset, true);
  assert.match(String(result.resetBecause), NULL_ERROR);
  assert.equal(state.deleted, 1);
  assert.deepEqual(state.opens, ['main', 'worker']);
  assert.deepEqual(steps, ['main-thread']);
});

test('worker merely unsupported: the saved copy is kept (no reset)', async () => {
  const { state, startStore } = makeBrowser({ nextBatch: 's1', roomsData: {} });
  const result = await openSyncStoreWithRecovery({
    open: async () => startStore(),
    reset: async () => {
      state.deleted += 1;
    },
  });
  assert.equal(result.reset, false);
  assert.equal(state.deleted, 0);
});

test('after the reset the worker fails too: main thread is the last resort', async () => {
  const { state, startStore } = makeBrowser(null);
  const result = await openSyncStoreWithRecovery({
    open: async (useWorker) => {
      state.opens.push(useWorker ? 'worker' : 'main');
      if (useWorker) throw new Error('no module workers here');
      return startStore();
    },
    reset: async () => {
      state.record = {};
    },
  });
  assert.equal(result.reset, true);
  assert.deepEqual(state.opens, ['main', 'worker', 'main']);
});

test('a failing delete still tries to start; a real error is passed on', async () => {
  const { state, startStore } = makeBrowser(null);
  const steps = [];
  await assert.rejects(
    openSyncStoreWithRecovery({
      open: async (useWorker) => {
        state.opens.push(useWorker ? 'worker' : 'main');
        return startStore();
      },
      reset: async () => {
        throw new Error('delete failed');
      },
      log: (step) => steps.push(step),
    }),
    NULL_ERROR
  );
  assert.deepEqual(state.opens, ['main', 'worker', 'main']);
  assert.deepEqual(steps, ['main-thread', 'reset', 'worker-after-reset']);
});

const fakeFactory = (behaviour) => {
  const calls = [];
  return {
    calls,
    deleteDatabase(name) {
      calls.push(name);
      const req = { onsuccess: null, onerror: null, onblocked: null, error: undefined };
      setTimeout(() => {
        if (behaviour === 'ok') req.onsuccess?.({});
        if (behaviour === 'error') {
          req.error = new Error('nope');
          req.onerror?.({});
        }
        if (behaviour === 'blocked') req.onblocked?.({});
        if (behaviour === 'blocked-then-ok') {
          req.onblocked?.({});
          setTimeout(() => req.onsuccess?.({}), 5);
        }
      }, 1);
      return req;
    },
  };
};

test('deleteSyncStoreDb deletes ONLY the saved /sync copy, by its exact name', async () => {
  const f = fakeFactory('ok');
  await deleteSyncStoreDb(f);
  assert.deepEqual(f.calls, ['matrix-js-sdk:web-sync-store']);
  // the login lives in localStorage, the keys in the crypto databases: never named here
  assert.ok(!/crypto/i.test(SYNC_STORE_IDB_NAME));
});

test('deleteSyncStoreDb: blocked resolves after the wait, errors reject', async () => {
  await deleteSyncStoreDb(fakeFactory('blocked'), SYNC_STORE_IDB_NAME, 20);
  await deleteSyncStoreDb(fakeFactory('blocked-then-ok'), SYNC_STORE_IDB_NAME, 10_000);
  await assert.rejects(deleteSyncStoreDb(fakeFactory('error')), /nope/);
  await assert.rejects(deleteSyncStoreDb(undefined), /not available/);
});

test('the name matches what the app gives the SDK', () => {
  const lite = readFileSync(new URL('../src/client/lite-store.ts', import.meta.url), 'utf8');
  const dbName = lite.match(/export const SYNC_DB_NAME = '([^']+)'/)?.[1];
  assert.equal(SYNC_STORE_IDB_NAME, `matrix-js-sdk:${dbName}`);
});
