// The "Remove from all Connect Bern groups" flow, without React (unit-tested):
//   request() → 5 s "Removing <name>… Undo" → only then POST /cbmod/remove → per-group result.
// The same person can be pending only once: a double click, or the menu + the alert button,
// sends ONE request.

import { UNDO_MS, createUndoTimer } from './cbmodCore';
import type { CbRemoveResult, Timers } from './cbmodCore';

export type RemoveTarget = {
  userId: string;
  name: string;
  eventId?: string | null;
  roomId?: string | null;
  /** Only after the server refused (admin / own account / bot) and he confirmed. */
  force?: boolean;
};

export type RemoveItem = RemoveTarget & {
  id: number;
  phase: 'pending' | 'sending' | 'done' | 'error' | 'undone';
  startedAt: number;
  undoMs: number;
  result?: CbRemoveResult;
  error?: string;
};

export type RemoveQueue = {
  items: () => RemoveItem[];
  subscribe: (l: () => void) => () => void;
  /** Returns the item id, or undefined when this person is already being removed. */
  request: (t: RemoveTarget) => number | undefined;
  undo: (id: number) => boolean;
  dismiss: (id: number) => void;
};

export const createRemoveQueue = (
  post: (t: RemoveTarget) => Promise<CbRemoveResult>,
  opts: { ms?: number; timers?: Timers; now?: () => number } = {}
): RemoveQueue => {
  const ms = opts.ms ?? UNDO_MS;
  const now = opts.now ?? (() => Date.now());
  let items: RemoveItem[] = [];
  const timers = new Map<number, ReturnType<typeof createUndoTimer>>();
  const listeners = new Set<() => void>();
  let nextId = 1;
  const emit = () => listeners.forEach((l) => l());
  const patch = (id: number, p: Partial<RemoveItem>) => {
    items = items.map((it) => (it.id === id ? { ...it, ...p } : it));
    emit();
  };

  const fire = (id: number) => {
    const it = items.find((i) => i.id === id);
    if (!it || it.phase !== 'pending') return;
    patch(id, { phase: 'sending' });
    post({
      userId: it.userId,
      name: it.name,
      eventId: it.eventId,
      roomId: it.roomId,
      force: it.force,
    })
      .then((result) => patch(id, { phase: 'done', result }))
      .catch((e: unknown) =>
        patch(id, { phase: 'error', error: e instanceof Error ? e.message : String(e) })
      );
  };

  return {
    items: () => items,
    subscribe: (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    request: (t) => {
      const busy = items.find(
        (i) => i.userId === t.userId && (i.phase === 'pending' || i.phase === 'sending')
      );
      if (busy) return undefined;
      const id = nextId;
      nextId += 1;
      // a finished entry for the same person is replaced by the new attempt
      items = items.filter((i) => i.userId !== t.userId);
      items = [...items, { ...t, id, phase: 'pending', startedAt: now(), undoMs: ms }];
      const timer = createUndoTimer(() => fire(id), ms, opts.timers);
      timers.set(id, timer);
      timer.start();
      emit();
      return id;
    },
    undo: (id) => {
      const timer = timers.get(id);
      if (!timer || !timer.undo()) return false;
      patch(id, { phase: 'undone' });
      return true;
    },
    dismiss: (id) => {
      const it = items.find((i) => i.id === id);
      if (it && it.phase === 'pending') timers.get(id)?.undo();
      timers.delete(id);
      items = items.filter((i) => i.id !== id);
      emit();
    },
  };
};
