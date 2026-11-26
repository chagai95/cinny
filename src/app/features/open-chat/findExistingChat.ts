/**
 * Looks up the existing private chat with a person (see utils/existingChat.ts
 * for the rules). Read-only: a scan of the loaded rooms, then — only when that
 * finds nothing — the server's mutual-rooms list and, for chats the app has not
 * loaded (lite mode), a room summary + the state of the few small candidates.
 * Nothing is created, joined or written.
 */
import type { MatrixClient, Room } from 'matrix-js-sdk';
import { getBridgeInfo, DmRoomLike } from '../../utils/dmAvatar';
import {
  ChatLookupContext,
  ChatMatch,
  ChatRoomView,
  RawStateEvent,
  UnloadedCandidate,
  findChatAmong,
  isBridgeGhost,
  matchChatRoom,
  orderUnloadedCandidates,
  pickBestChat,
  readDirectContent,
  viewFromState,
} from '../../utils/existingChat';
import { readLiteIndex } from '../../../client/lite-index';

/** A 1:1 portal holds me, the contact, the bot and at most my own puppet (+ a retired ghost). */
export const MAX_DM_MEMBERS = 5;
/** How many not-loaded rooms we are willing to ask the server about. */
export const MAX_UNLOADED_CHECKS = 12;
/** Mutual-room pages to read (a bridge bot shares thousands of rooms; a person a handful). */
const MAX_MUTUAL_PAGES = 3;

export type ExistingChatResult = {
  /** The chat to open, when one exists. */
  roomId?: string;
  /** False when the chat is not loaded in the app yet (lite mode). */
  loaded: boolean;
  /** The person is a bridge ghost (WhatsApp, Telegram …), not a Matrix account. */
  ghost: boolean;
  reason?: ChatMatch['reason'];
};

const FUNCTIONAL_MEMBERS = 'io.element.functional_members';

const viewOfRoom = (room: Room): ChatRoomView => {
  const state = (type: string): Record<string, unknown> | undefined => {
    try {
      return room.currentState.getStateEvents(type, '')?.getContent() ?? undefined;
    } catch {
      return undefined;
    }
  };
  const bridge = getBridgeInfo(room as unknown as DmRoomLike);
  const functional = state(FUNCTIONAL_MEMBERS)?.service_members;
  const topic = state('m.room.topic')?.topic;
  return {
    roomId: room.roomId,
    joined: room.getMyMembership() === 'join',
    bridge,
    functionalMembers: Array.isArray(functional)
      ? functional.filter((m): m is string => typeof m === 'string')
      : [],
    memberIds: room
      .getMembers()
      .filter((m) => m.membership === 'join' || m.membership === 'invite')
      .map((m) => m.userId),
    memberCount: room.getJoinedMemberCount() + room.getInvitedMemberCount(),
    topic: typeof topic === 'string' ? topic : undefined,
    ts: room.getLastActiveTimestamp() || 0,
  };
};

type MutualRoomsPage = { joined?: string[]; next_batch?: string };

const fetchMutualRooms = async (mx: MatrixClient, userId: string): Promise<Set<string>> => {
  const rooms = new Set<string>();
  let from: string | undefined;
  for (let page = 0; page < MAX_MUTUAL_PAGES; page += 1) {
    // eslint-disable-next-line no-await-in-loop
    const result = await mx.http.authedRequest<MutualRoomsPage>(
      'GET' as never,
      '/mutual_rooms',
      { user_id: userId, from },
      undefined,
      { prefix: '/_matrix/client/v1' }
    );
    (result.joined ?? []).forEach((id) => rooms.add(id));
    from = result.next_batch;
    if (typeof from !== 'string') break;
  }
  return rooms;
};

type RoomSummary = { membership?: string; num_joined_members?: number };

/** A homeserver can sit on one room's state for minutes (seen with a remote room). */
export const STATE_TIMEOUT_MS = 8000;

const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });

/**
 * One not-loaded room: skip big rooms on the cheap summary, read the state of
 * small ones. `trustDirect`: a plain Matrix user's room that m.direct lists
 * under them needs no state at all (upstream's own rule) — only that I am in it.
 */
const viewOfUnloadedRoom = async (
  mx: MatrixClient,
  roomId: string,
  ts: number,
  trustDirect: boolean
): Promise<ChatRoomView | undefined> => {
  try {
    const summary = await withTimeout<RoomSummary>(
      mx.http.authedRequest<RoomSummary>(
        'GET' as never,
        `/room_summary/${encodeURIComponent(roomId)}`,
        undefined,
        undefined,
        { prefix: '/_matrix/client/v1' }
      ),
      STATE_TIMEOUT_MS
    );
    if (summary.membership !== 'join') return undefined;
    if (trustDirect) {
      return {
        roomId,
        joined: true,
        functionalMembers: [],
        memberIds: [],
        memberCount: summary.num_joined_members,
        ts,
      };
    }
    if ((summary.num_joined_members ?? 0) > MAX_DM_MEMBERS) return undefined;
    const state = (await withTimeout<unknown>(
      mx.roomState(roomId),
      STATE_TIMEOUT_MS
    )) as unknown as RawStateEvent[];
    return viewFromState(roomId, mx.getSafeUserId(), state, ts);
  } catch {
    return undefined; // not reachable / not mine any more: simply not a match
  }
};

export const findExistingChat = async (
  mx: MatrixClient,
  userId: string,
  displayName?: string
): Promise<ExistingChatResult> => {
  const myUserId = mx.getSafeUserId();
  const direct = readDirectContent(mx.getAccountData('m.direct' as never)?.getContent(), userId);
  const ctx: ChatLookupContext = { myUserId, userId, ...direct };

  const views = mx
    .getRooms()
    .filter((room) => room.getMyMembership() === 'join')
    .map(viewOfRoom);
  const bots = new Set<string>();
  views.forEach((view) => {
    if (view.bridge?.bridgebot) bots.add(view.bridge.bridgebot);
  });
  const ghost = isBridgeGhost(userId, bots);
  const result = (match: ChatMatch | undefined, loaded: boolean): ExistingChatResult => ({
    roomId: match?.roomId,
    reason: match?.reason,
    loaded,
    ghost,
  });

  // 1. What the app already knows.
  const local = findChatAmong(views, ctx);
  if (local && local.reason !== 'pair') return result(local, true);
  if (userId === myUserId || bots.has(userId)) return result(local, true);

  // 2. Ask the server which rooms we share (covers members not lazy-loaded yet
  //    and chats that are not loaded at all).
  let mutual: Set<string>;
  try {
    mutual = await fetchMutualRooms(mx, userId);
  } catch (err) {
    if (local) return result(local, true);
    // A server that answers but does not offer mutual rooms: go on with what
    // m.direct lists. No answer at all: say so instead of claiming "no chat".
    if (typeof (err as { httpStatus?: number })?.httpStatus !== 'number') {
      throw new Error('Could not check your chats with this person.');
    }
    mutual = new Set();
  }
  const withMutual = findChatAmong(views, { ...ctx, mutual });
  if (withMutual) return result(withMutual, true);

  // 3. Chats that are not loaded: the shared rooms plus the m.direct ones.
  const loadedIds = new Set(mx.getRooms().map((room) => room.roomId));
  const index = new Map(readLiteIndex().map((row) => [row[0], row] as const));
  const candidates: UnloadedCandidate[] = Array.from(new Set([...mutual, ...direct.directForUser]))
    .filter((id) => !loadedIds.has(id))
    .map((id) => ({ roomId: id, name: index.get(id)?.[1], ts: index.get(id)?.[3] ?? 0 }));
  const ordered = orderUnloadedCandidates(
    candidates,
    direct.directForUser,
    displayName,
    MAX_UNLOADED_CHECKS
  );
  const unloadedViews = await Promise.all(
    ordered.map((id) =>
      viewOfUnloadedRoom(mx, id, index.get(id)?.[3] ?? 0, !ghost && direct.directForUser.has(id))
    )
  );
  const matches = unloadedViews.flatMap((view) => {
    if (!view) return [];
    const reason = matchChatRoom(view, { ...ctx, mutual });
    return reason ? [{ roomId: view.roomId, reason, ts: view.ts }] : [];
  });
  return result(pickBestChat(matches), false);
};
