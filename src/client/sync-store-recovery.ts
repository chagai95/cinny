/*
 * Never let a damaged saved copy of the chats stop the app from opening.
 *
 * matrix-js-sdk keeps the last /sync result in its own IndexedDB database
 * (`matrix-js-sdk:web-sync-store`, one big record of 13-19 MB on his account).
 * When the browser cannot read that record back, the SDK's store start-up
 * throws and Cinny shows "Failed to load. …" with nothing but a Retry button
 * that fails the same way forever:
 *
 *  - a DAMAGED record is handed back by Chrome as `null` (checked in headless
 *    Chrome 149: a corrupted large-value file reads back as null), and
 *    `LocalIndexedDBStoreBackend.init()` then does `syncData.nextBatch` →
 *    "Cannot read properties of null (reading 'nextBatch')" (seen 2026-12-09);
 *  - a TRUNCATED / missing large-value file fails the read instead
 *    ("Failed to read large IndexedDB value", "Data lost due to missing file").
 *
 * That database is only a cache of what the server has: dropping it costs one
 * full first load (like "Clear Cache"), nothing else. The login (localStorage)
 * and the encryption keys (the separate crypto databases) are never touched —
 * only this one database is deleted, by its exact name.
 */

/** The real IndexedDB name of the saved /sync copy (the SDK prefixes `dbName`). */
export const SYNC_STORE_IDB_NAME = 'matrix-js-sdk:web-sync-store';

export type RecoveryStep = 'main-thread' | 'reset' | 'worker-after-reset' | 'main-after-reset';

export type RecoveryResult<T> = {
  value: T;
  /** the saved copy had to be dropped: this start is a full first load */
  reset: boolean;
  /** the error that made us drop it */
  resetBecause?: unknown;
};

export type RecoveryOptions<T> = {
  /** Build a client + store and start the store. Must clean up after itself when it throws. */
  open: (useWorker: boolean) => Promise<T>;
  /** Delete the saved /sync copy (and only that). */
  reset: (because: unknown) => Promise<void>;
  /** progress / diagnostics */
  log?: (step: RecoveryStep, err?: unknown) => void;
};

/**
 * Called after the normal start (worker store) failed.
 *
 * 1. Same saved copy on the main thread (the worker may simply be unsupported).
 * 2. Still failing → the saved copy itself is unreadable: drop it, then start
 *    empty — with the worker first (much lighter on a big account), the main
 *    thread as the last resort. An error from that last step is real (no
 *    IndexedDB at all, …) and is passed on.
 */
export const openSyncStoreWithRecovery = async <T>({
  open,
  reset,
  log,
}: RecoveryOptions<T>): Promise<RecoveryResult<T>> => {
  try {
    const value = await open(false);
    return { value, reset: false };
  } catch (err) {
    log?.('main-thread', err);
    try {
      await reset(err);
    } catch (resetErr) {
      // a failed delete leaves the same broken copy: still try, the error below tells
      log?.('reset', resetErr);
    }
    try {
      const value = await open(true);
      return { value, reset: true, resetBecause: err };
    } catch (workerErr) {
      log?.('worker-after-reset', workerErr);
      const value = await open(false);
      return { value, reset: true, resetBecause: err };
    }
  }
};

type IdbFactoryLike = {
  deleteDatabase: (name: string) => {
    onsuccess: ((this: unknown, ev: unknown) => unknown) | null;
    onerror: ((this: unknown, ev: unknown) => unknown) | null;
    onblocked: ((this: unknown, ev: unknown) => unknown) | null;
    error?: unknown;
  };
};

/**
 * Delete the saved /sync copy. Resolves when deleted; a delete that stays
 * "blocked" (a connection that never closes) resolves after `blockedMs` —
 * IndexedDB queues the next open behind the pending delete anyway.
 */
export const deleteSyncStoreDb = (
  factory: IdbFactoryLike | undefined = (globalThis as { indexedDB?: IdbFactoryLike }).indexedDB,
  name = SYNC_STORE_IDB_NAME,
  blockedMs = 10_000
): Promise<void> =>
  new Promise((resolve, reject) => {
    if (!factory) {
      reject(new Error('IndexedDB not available'));
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const req = factory.deleteDatabase(name);
    req.onsuccess = () => {
      if (timer) clearTimeout(timer);
      resolve();
    };
    req.onerror = () => {
      if (timer) clearTimeout(timer);
      reject(req.error ?? new Error(`could not delete ${name}`));
    };
    req.onblocked = () => {
      timer = timer ?? setTimeout(resolve, blockedMs);
    };
  });
