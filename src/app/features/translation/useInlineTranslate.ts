// React side of the inline Translate button rule (the rule itself: inlineTranslateRule.ts).
//
//   useRoomInlineTranslate(room)  -> this chat's switch (room account data), live
//   useReadLanguages()            -> the "languages I read" list (global account data), live
//   useLanguageVerdict(...)       -> foreign / read / unsure for one message, undefined until known
//
// A timeline shows many messages at once, and every one of them asks for the same two settings.
// So each setting has ONE listener on the SDK (per chat / per account) that fans out to the
// messages through useSyncExternalStore, instead of one SDK listener per message.

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { ClientEvent, MatrixClient, MatrixEvent, Room, RoomEvent } from 'matrix-js-sdk';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import {
  LanguageVerdict,
  ROOM_TRANSLATE_TYPE,
  TRANSLATE_SETTINGS_TYPE,
  judgeDetection,
  readInlineSwitch,
  readLanguages,
} from './inlineTranslateRule';
import { detectForEvent, peekDetection } from './languageDetect';

type Store<T> = {
  get: () => T;
  subscribe: (listener: () => void) => () => void;
  /** Show a value at once, before the server has echoed it. */
  setLocal: (value: T) => void;
};

// ---- per chat: the switch ------------------------------------------------------------------

const roomStores = new WeakMap<Room, Store<boolean>>();

const getRoomStore = (mx: MatrixClient, room: Room): Store<boolean> => {
  const existing = roomStores.get(room);
  if (existing) return existing;

  const listeners = new Set<() => void>();
  let value = readInlineSwitch(room.getAccountData(ROOM_TRANSLATE_TYPE)?.getContent());
  let asked = false;
  const set = (next: boolean) => {
    if (next === value) return;
    value = next;
    listeners.forEach((l) => l());
  };
  const onAccountData = (event: MatrixEvent) => {
    if (event.getType() === ROOM_TRANSLATE_TYPE) set(readInlineSwitch(event.getContent()));
  };
  // A chat opened on demand in lite mode ("older chats") is built without any of its account
  // data, so the switch would read "off" there although it is on. Such a chat has NO account
  // data at all (a normally synced one has at least its read marker): ask the server once.
  const askServerOnce = () => {
    if (asked) return;
    asked = true;
    if (room.accountData.size > 0 || room.getAccountData(ROOM_TRANSLATE_TYPE)) return;
    const userId = mx.getUserId();
    if (!userId) return;
    const path = `/user/${encodeURIComponent(userId)}/rooms/${encodeURIComponent(
      room.roomId
    )}/account_data/${encodeURIComponent(ROOM_TRANSLATE_TYPE)}`;
    mx.http
      .authedRequest<unknown>('GET' as never, path)
      .then((content: unknown) => {
        // a live event that arrived meanwhile wins
        if (!room.getAccountData(ROOM_TRANSLATE_TYPE)) set(readInlineSwitch(content));
      })
      .catch(() => undefined); // 404 = never set = off
  };

  const store: Store<boolean> = {
    get: () => value,
    subscribe: (listener) => {
      if (listeners.size === 0) {
        room.on(RoomEvent.AccountData, onAccountData);
        // catch up on anything that changed while nobody was listening
        const event = room.getAccountData(ROOM_TRANSLATE_TYPE);
        if (event) value = readInlineSwitch(event.getContent());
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

export type RoomInlineTranslate = {
  inline: boolean;
  setInline: (inline: boolean) => Promise<void>;
};

/** This chat's "Show Translate button in this chat" switch. Follows changes from other devices. */
export const useRoomInlineTranslate = (room: Room): RoomInlineTranslate => {
  const mx = useMatrixClient();
  const store = getRoomStore(mx, room);
  const inline = useSyncExternalStore(store.subscribe, store.get);
  const setInline = useCallback(
    async (next: boolean) => {
      const previous = store.get();
      store.setLocal(next);
      try {
        // keep whatever else the other app may have stored under the same key
        const current = room.getAccountData(ROOM_TRANSLATE_TYPE)?.getContent() ?? {};
        await mx.setRoomAccountData(room.roomId, ROOM_TRANSLATE_TYPE, { ...current, inline: next });
      } catch (e) {
        store.setLocal(previous);
        throw e;
      }
    },
    [mx, room, store]
  );
  return { inline, setInline };
};

// ---- per account: the languages he reads ---------------------------------------------------

const settingsStores = new WeakMap<MatrixClient, Store<string[]>>();

const sameList = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((code, i) => code === b[i]);

const getSettingsStore = (mx: MatrixClient): Store<string[]> => {
  const existing = settingsStores.get(mx);
  if (existing) return existing;

  const listeners = new Set<() => void>();
  const read = () =>
    readLanguages(mx.getAccountData(TRANSLATE_SETTINGS_TYPE as never)?.getContent());
  let value = read();
  const set = (next: string[]) => {
    if (sameList(next, value)) return;
    value = next;
    listeners.forEach((l) => l());
  };
  const onAccountData = (event: MatrixEvent) => {
    if (event.getType() === TRANSLATE_SETTINGS_TYPE) set(readLanguages(event.getContent()));
  };
  const store: Store<string[]> = {
    get: () => value,
    subscribe: (listener) => {
      if (listeners.size === 0) {
        mx.on(ClientEvent.AccountData, onAccountData);
        set(read());
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) mx.removeListener(ClientEvent.AccountData, onAccountData);
      };
    },
    setLocal: set,
  };
  settingsStores.set(mx, store);
  return store;
};

export type ReadLanguages = {
  languages: string[];
  setLanguages: (languages: string[]) => Promise<void>;
};

/** The "languages I read" list. Follows changes from other devices. */
export const useReadLanguages = (): ReadLanguages => {
  const mx = useMatrixClient();
  const store = getSettingsStore(mx);
  const languages = useSyncExternalStore(store.subscribe, store.get);
  const setLanguages = useCallback(
    async (next: string[]) => {
      const previous = store.get();
      store.setLocal(next);
      try {
        const current = mx.getAccountData(TRANSLATE_SETTINGS_TYPE as never)?.getContent() ?? {};
        await mx.setAccountData(
          TRANSLATE_SETTINGS_TYPE as never,
          { ...current, read_languages: next } as never
        );
      } catch (e) {
        store.setLocal(previous);
        throw e;
      }
    },
    [mx, store]
  );
  return { languages, setLanguages };
};

// ---- per message: the language -------------------------------------------------------------

/**
 * foreign / read / unsure for one message, or undefined while it is not known. Detection runs
 * only when `enabled` (the chat's switch is on), in the background, once per message.
 */
export const useLanguageVerdict = (
  eventId: string,
  text: string | null,
  readList: string[],
  enabled: boolean
): LanguageVerdict | undefined => {
  const [, bump] = useState(0);
  const active = enabled && text !== null && eventId !== '';
  const detection = active ? peekDetection(eventId, text) : undefined;

  useEffect(() => {
    if (!active || text === null || peekDetection(eventId, text)) return undefined;
    let alive = true;
    detectForEvent(eventId, text).then(() => {
      if (alive) bump((n) => n + 1);
    });
    return () => {
      alive = false;
    };
  }, [active, eventId, text]);

  return useMemo(
    () => (detection ? judgeDetection(detection, readList) : undefined),
    [detection, readList]
  );
};
