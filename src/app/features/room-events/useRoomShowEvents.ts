// React side of the "Show room events in this chat" switch (the rule: roomEventsRule.ts).
//
// One SDK listener per chat fans out through useSyncExternalStore, so a change made in the
// Android app (it arrives with /sync as room account data) applies at once, without a reload.

import { useCallback, useSyncExternalStore } from 'react';
import { MatrixClient, MatrixEvent, Room, RoomEvent } from 'matrix-js-sdk';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { ROOM_TIMELINE_TYPE, readShowEvents, showEventsContent } from './roomEventsRule';

type Store = {
  get: () => boolean;
  subscribe: (listener: () => void) => () => void;
  /** Show a value at once, before the server has echoed it. */
  setLocal: (value: boolean) => void;
};

const roomStores = new WeakMap<Room, Store>();

const getRoomStore = (mx: MatrixClient, room: Room): Store => {
  const existing = roomStores.get(room);
  if (existing) return existing;

  const listeners = new Set<() => void>();
  let value = readShowEvents(room.getAccountData(ROOM_TIMELINE_TYPE)?.getContent());
  let asked = false;
  const set = (next: boolean) => {
    if (next === value) return;
    value = next;
    listeners.forEach((l) => l());
  };
  const onAccountData = (event: MatrixEvent) => {
    if (event.getType() === ROOM_TIMELINE_TYPE) set(readShowEvents(event.getContent()));
  };
  // A chat opened on demand in lite mode ("older chats") is built without any of its account
  // data. Such a chat has NO account data at all (a normally synced one has at least its read
  // marker): ask the server once.
  const askServerOnce = () => {
    if (asked) return;
    asked = true;
    if (room.accountData.size > 0 || room.getAccountData(ROOM_TIMELINE_TYPE)) return;
    const userId = mx.getUserId();
    if (!userId) return;
    const path = `/user/${encodeURIComponent(userId)}/rooms/${encodeURIComponent(
      room.roomId
    )}/account_data/${encodeURIComponent(ROOM_TIMELINE_TYPE)}`;
    mx.http
      .authedRequest<unknown>('GET' as never, path)
      .then((content: unknown) => {
        // a live event that arrived meanwhile wins
        if (!room.getAccountData(ROOM_TIMELINE_TYPE)) set(readShowEvents(content));
      })
      .catch(() => undefined); // 404 = never set = hidden
  };

  const store: Store = {
    get: () => value,
    subscribe: (listener) => {
      if (listeners.size === 0) {
        room.on(RoomEvent.AccountData, onAccountData);
        const event = room.getAccountData(ROOM_TIMELINE_TYPE);
        if (event) value = readShowEvents(event.getContent());
        askServerOnce();
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) room.removeListener(RoomEvent.AccountData, onAccountData);
      };
    },
    setLocal: set,
  };
  roomStores.set(room, store);
  return store;
};

export type RoomShowEvents = {
  showEvents: boolean;
  setShowEvents: (show: boolean) => Promise<void>;
};

/** This chat's "Show room events in this chat" switch. Follows changes from other devices. */
export const useRoomShowEvents = (room: Room): RoomShowEvents => {
  const mx = useMatrixClient();
  const store = getRoomStore(mx, room);
  const showEvents = useSyncExternalStore(store.subscribe, store.get);
  const setShowEvents = useCallback(
    async (next: boolean) => {
      const previous = store.get();
      store.setLocal(next);
      try {
        const current = room.getAccountData(ROOM_TIMELINE_TYPE)?.getContent();
        await mx.setRoomAccountData(
          room.roomId,
          ROOM_TIMELINE_TYPE,
          showEventsContent(current, next) as never
        );
      } catch (e) {
        store.setLocal(previous);
        throw e;
      }
    },
    [mx, room, store]
  );
  return { showEvents, setShowEvents };
};
