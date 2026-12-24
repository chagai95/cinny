// The call link a chat uses (rules and storage: callLink.ts), live from /sync.

import { useSyncExternalStore } from 'react';
import {
  MatrixClient,
  MatrixEvent,
  Method,
  Room,
  RoomEvent,
  RoomStateEvent,
  ClientEvent,
} from 'matrix-js-sdk';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import {
  CALL_INVITE,
  CALL_LINK_TYPE,
  CallEvent,
  effectiveCallLink,
  linkOfInvite,
  newestLinkFromOthers,
} from './callLink';

type Store = { get: () => string | undefined; subscribe: (listener: () => void) => () => void };

const stores = new WeakMap<Room, Store>();

const createStore = (mx: MatrixClient, room: Room): Store => {
  const listeners = new Set<() => void>();
  const roomPath = `/rooms/${encodeURIComponent(room.roomId)}`;
  let value: string | undefined;
  let theirs: string | undefined;
  /** What the server said, for a chat whose copy here came without it (lite mode). */
  let fetchedMine: unknown;
  let fetchedShared: unknown;
  let asked = false;

  const update = () => {
    const mine = room.getAccountData(CALL_LINK_TYPE)?.getContent() ?? fetchedMine;
    const shared =
      room.currentState.getStateEvents(CALL_LINK_TYPE, '')?.getContent() ?? fetchedShared;
    const next = effectiveCallLink(mine, shared, theirs);
    if (next === value) return;
    value = next;
    listeners.forEach((l) => l());
  };

  const askServer = async () => {
    if (asked) return;
    asked = true;
    const me = mx.getSafeUserId();
    // A chat opened on demand in lite mode is built without any account data (see
    // useRoomShowEvents.ts): ask once.
    if (room.accountData.size === 0) {
      const get = (path: string) =>
        mx.http.authedRequest<unknown>(Method.Get, path).catch(() => undefined); // 404 = not set
      [fetchedMine, fetchedShared] = await Promise.all([
        get(`/user/${encodeURIComponent(me)}${roomPath}/account_data/${CALL_LINK_TYPE}`),
        get(`${roomPath}/state/${CALL_LINK_TYPE}/`),
      ]);
      update();
    }
    // No link of its own: the one the other person's calls carry. Only in a chat of two — bridged
    // chats (always with the bridge's bot) never have such calls.
    if (value || room.getJoinedMemberCount() !== 2) return;
    try {
      const res = await mx.http.authedRequest<{ chunk?: CallEvent[] }>(
        Method.Get,
        `${roomPath}/messages`,
        {
          dir: 'b',
          limit: '10',
          filter: JSON.stringify({
            types: [CALL_INVITE],
            not_senders: [me],
            lazy_load_members: true,
          }),
        }
      );
      theirs = theirs ?? newestLinkFromOthers(res.chunk ?? [], me);
      update();
    } catch {
      asked = false; // offline: ask again the next time the chat is opened
    }
  };

  const onAccountData = (event: MatrixEvent) => {
    if (event.getType() === CALL_LINK_TYPE) update();
  };
  const onState = (event: MatrixEvent) => {
    if (event.getType() === CALL_LINK_TYPE && event.getRoomId() === room.roomId) update();
  };
  const onEvent = (event: MatrixEvent) => {
    if (event.getType() !== CALL_INVITE || event.getRoomId() !== room.roomId) return;
    if (event.getSender() === mx.getUserId()) return;
    theirs = linkOfInvite(event.getContent()) ?? theirs;
    update();
  };

  return {
    get: () => value,
    subscribe: (listener) => {
      if (listeners.size === 0) {
        room.on(RoomEvent.AccountData, onAccountData);
        mx.on(RoomStateEvent.Events, onState);
        mx.on(ClientEvent.Event, onEvent);
        update();
        askServer();
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        room.removeListener(RoomEvent.AccountData, onAccountData);
        mx.removeListener(RoomStateEvent.Events, onState);
        mx.removeListener(ClientEvent.Event, onEvent);
      };
    },
  };
};

export const useRoomCallLink = (room: Room): string | undefined => {
  const mx = useMatrixClient();
  let store = stores.get(room);
  if (!store) {
    store = createStore(mx, room);
    stores.set(room, store);
  }
  return useSyncExternalStore(store.subscribe, store.get);
};
