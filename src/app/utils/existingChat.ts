/**
 * "Open chat": find the one-to-one chat that ALREADY exists with a person.
 *
 * Upstream's "Message" button only knows the m.direct account data keyed by
 * the exact user id, and otherwise offers to create a new chat. For bridged
 * people (WhatsApp, Telegram, Signal …) that misses most chats:
 *
 * - a bridged 1:1 chat is a normal room with me, the contact's ghost, the
 *   bridge bot and sometimes the bridge's puppet of my own account;
 * - WhatsApp has TWO ghosts per person. Since the bridge moved to "LID" ids
 *   (2026-10-31) a private chat holds `@whatsapp_lid-<lid>` while m.direct
 *   still lists the room under the retired `@whatsapp_<phone>` ghost — so a
 *   lookup by the tapped id finds nothing in either direction.
 *
 * This module decides, for ONE room, whether it is the private chat with a
 * given user, from data the client can see: the room's `m.bridge` state
 * (`com.beeper.room_type: "dm"`, `channel.id`), its members, its topic (the
 * server writes "📞 +41 79 …" into every WhatsApp private chat), m.direct and
 * the server's mutual-rooms answer. It never guesses across people: a room
 * only matches when one of those sources ties it to this exact user.
 *
 * Pure logic, structurally typed, so it runs in a plain node unit test.
 */

export type ChatBridgeInfo = {
  bridgebot?: string;
  /** `com.beeper.room_type` — "dm" for a bridged 1:1 chat. */
  roomType?: string;
  /** Remote id of my own account on that network (mautrix `fi.mau.receiver`). */
  receiver?: string;
  /** Remote id of the chat, e.g. "208031790944286@lid" or "user:658736473". */
  channelId?: string;
};

export type ChatRoomView = {
  roomId: string;
  /** I am a joined member. */
  joined: boolean;
  bridge?: ChatBridgeInfo;
  /** `io.element.functional_members` service members (bridge bot, own puppet). */
  functionalMembers: string[];
  /** Joined + invited member ids, as far as they are known (lazy loading!). */
  memberIds: string[];
  /** Joined + invited member count the server reported, when known. */
  memberCount?: number;
  topic?: string;
  /** Last activity, only used to choose between several matching chats. */
  ts: number;
};

export type ChatLookupContext = {
  myUserId: string;
  /** The person whose chat we are looking for. */
  userId: string;
  /** Rooms m.direct lists under exactly this user id. */
  directForUser: Set<string>;
  /** Every room m.direct lists, under anybody. */
  allDirect: Set<string>;
  /** Rooms the SERVER says this user and I are both joined to; undefined = not asked. */
  mutual?: Set<string>;
};

/**
 * Why a room is the chat with this person, strongest first:
 * - `member`  the person is in a room the bridge marks as a 1:1 chat
 * - `channel` the bridge's chat id is this ghost's id
 * - `phone`   WhatsApp: the chat's phone number is this ghost's number
 * - `direct`  m.direct lists the room under this user id
 * - `pair`    a plain two-person room with them
 */
export type ChatMatchReason = 'member' | 'channel' | 'phone' | 'direct' | 'pair';

const REASON_RANK: Record<ChatMatchReason, number> = {
  member: 5,
  channel: 5,
  phone: 4,
  direct: 3,
  pair: 1,
};

type ParsedUserId = { localpart: string; server: string };

const parseUserId = (userId: string): ParsedUserId | undefined => {
  if (!userId.startsWith('@')) return undefined;
  const colon = userId.indexOf(':');
  if (colon < 2) return undefined;
  return { localpart: userId.slice(1, colon), server: userId.slice(colon + 1) };
};

/** "whatsapp_lid-123" → ["whatsapp", "lid-123"]; no underscore → undefined. */
const splitGhostLocalpart = (localpart: string): [string, string] | undefined => {
  const at = localpart.indexOf('_');
  if (at < 1 || at === localpart.length - 1) return undefined;
  return [localpart.slice(0, at), localpart.slice(at + 1)];
};

/**
 * Is `userId` a ghost of the bridge whose bot is `bridgebot`?
 * (`@whatsapp_…:server` belongs to `@whatsappbot:server`, `@telegram_…` to
 * `@telegrambot` and so on — the naming every mautrix bridge here uses.)
 */
export const isGhostOfBot = (userId: string, bridgebot: string | undefined): boolean => {
  const user = parseUserId(userId);
  const bot = bridgebot ? parseUserId(bridgebot) : undefined;
  if (!user || !bot || user.server !== bot.server) return false;
  const ghost = splitGhostLocalpart(user.localpart);
  return !!ghost && bot.localpart === `${ghost[0]}bot`;
};

/** Is `userId` a bridge ghost of any of the known bridge bots? */
export const isBridgeGhost = (userId: string, bridgeBots: Iterable<string>): boolean =>
  Array.from(bridgeBots).some((bot) => isGhostOfBot(userId, bot));

/**
 * Does the bridge's chat id name this ghost?
 * "208031790944286@lid" ↔ `@whatsapp_lid-208031790944286:…`,
 * "41798522089@s.whatsapp.net" ↔ `@whatsapp_41798522089:…`,
 * "user:658736473" ↔ `@telegram_658736473:…`, a Signal uuid ↔ `@signal_<uuid>:…`.
 * Only for ghosts of that room's own bridge, so equal numbers on two networks
 * can never be confused.
 */
export const channelIdNamesGhost = (
  userId: string,
  channelId: string | undefined,
  bridgebot: string | undefined
): boolean => {
  if (!channelId || !isGhostOfBot(userId, bridgebot)) return false;
  const user = parseUserId(userId);
  const ghost = user ? splitGhostLocalpart(user.localpart) : undefined;
  if (!ghost) return false;
  const remoteId = channelId.split('@')[0].replace(/^user:/, '');
  if (!remoteId) return false;
  const expected = channelId.endsWith('@lid') ? `lid-${remoteId}` : remoteId;
  return ghost[1] === expected;
};

/** `@whatsapp_41798522089:…` → "41798522089"; LID ghosts and other networks → undefined. */
export const whatsappGhostPhone = (userId: string): string | undefined =>
  /^@whatsapp_(\d{6,20}):/.exec(userId)?.[1];

/** "📞 +41 79 852 20 89 · WhatsApp private chat" → "41798522089". */
export const topicPhone = (topic: string | undefined): string | undefined => {
  if (!topic) return undefined;
  const match = /\u{1F4DE}\s*\+([\d ]{6,30})/u.exec(topic);
  const digits = match?.[1].replace(/\D/g, '');
  return digits && digits.length >= 6 ? digits : undefined;
};

/**
 * Is this room the existing private chat with `ctx.userId`? Returns why, or
 * undefined. Never matches me, a bridge bot, a functional member or the
 * bridge's puppet of my own account.
 */
export const matchChatRoom = (
  view: ChatRoomView,
  ctx: ChatLookupContext
): ChatMatchReason | undefined => {
  const { userId, myUserId } = ctx;
  if (!view.joined || !userId || userId === myUserId) return undefined;

  const { bridge } = view;
  if (bridge?.bridgebot === userId || view.functionalMembers.includes(userId)) return undefined;
  if (bridge?.receiver && userId.includes(`_${bridge.receiver}:`)) return undefined;

  const inRoom = view.memberIds.includes(userId) || !!ctx.mutual?.has(view.roomId);
  const listedForUser = ctx.directForUser.has(view.roomId);

  if (bridge) {
    if (bridge.roomType === 'dm') {
      if (inRoom) return 'member';
      if (channelIdNamesGhost(userId, bridge.channelId, bridge.bridgebot)) return 'channel';
      const phone = whatsappGhostPhone(userId);
      if (phone && isGhostOfBot(userId, bridge.bridgebot) && topicPhone(view.topic) === phone) {
        return 'phone';
      }
      // the retired ghost of a contact the bridge moved to a new id (same bridge only)
      if (listedForUser && isGhostOfBot(userId, bridge.bridgebot)) return 'direct';
      return undefined;
    }
    // Older bridges do not say what kind of chat a portal is: trust m.direct only.
    if (bridge.roomType === undefined && listedForUser) return 'direct';
    return undefined; // a group, a channel, a space
  }

  if (listedForUser) return 'direct';
  if (inRoom && view.memberCount === 2) return 'pair';
  return undefined;
};

export type ChatMatch = { roomId: string; reason: ChatMatchReason; ts: number };

/** The best of several matching chats: strongest reason, then the most recent. */
export const pickBestChat = (matches: ChatMatch[]): ChatMatch | undefined =>
  matches.reduce<ChatMatch | undefined>((best, match) => {
    if (!best) return match;
    const diff = REASON_RANK[match.reason] - REASON_RANK[best.reason];
    if (diff > 0 || (diff === 0 && match.ts > best.ts)) return match;
    return best;
  }, undefined);

export const findChatAmong = (
  views: ChatRoomView[],
  ctx: ChatLookupContext
): ChatMatch | undefined =>
  pickBestChat(
    views.flatMap((view) => {
      const reason = matchChatRoom(view, ctx);
      return reason ? [{ roomId: view.roomId, reason, ts: view.ts }] : [];
    })
  );

/** m.direct content → the rooms listed under one user and under anybody. */
export const readDirectContent = (
  content: unknown,
  userId: string
): { directForUser: Set<string>; allDirect: Set<string> } => {
  const directForUser = new Set<string>();
  const allDirect = new Set<string>();
  if (content && typeof content === 'object') {
    Object.entries(content as Record<string, unknown>).forEach(([key, rooms]) => {
      if (!Array.isArray(rooms)) return;
      rooms.forEach((id) => {
        if (typeof id !== 'string') return;
        allDirect.add(id);
        if (key === userId) directForUser.add(id);
      });
    });
  }
  return { directForUser, allDirect };
};

export type RawStateEvent = {
  type?: string;
  state_key?: string;
  content?: Record<string, unknown>;
  origin_server_ts?: number;
};

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/**
 * The same view built from a raw `GET /rooms/{id}/state` answer — for chats the
 * app has not loaded (lite mode leaves quiet chats out).
 */
export const viewFromState = (
  roomId: string,
  myUserId: string,
  state: RawStateEvent[],
  ts = 0
): ChatRoomView => {
  const bridgeContents = state
    .filter((e) => (e.type === 'm.bridge' || e.type === 'uk.half-shot.bridge') && !!e.content)
    .map((e) => e.content as Record<string, unknown>);
  const bridgeContent =
    bridgeContents.find((c) => typeof c['com.beeper.room_type'] === 'string') ?? bridgeContents[0];
  const channel = (bridgeContent?.channel ?? {}) as Record<string, unknown>;
  const functional = state.find((e) => e.type === 'io.element.functional_members')?.content
    ?.service_members;
  const members = state.filter((e) => e.type === 'm.room.member' && !!e.state_key);
  const membershipOf = (e: RawStateEvent) => str(e.content?.membership);
  const present = members.filter((e) => ['join', 'invite'].includes(membershipOf(e) ?? ''));
  return {
    roomId,
    joined: members.some((e) => e.state_key === myUserId && membershipOf(e) === 'join'),
    bridge: bridgeContent
      ? {
          bridgebot: str(bridgeContent.bridgebot),
          roomType: str(bridgeContent['com.beeper.room_type']),
          receiver: str(channel['fi.mau.receiver']),
          channelId: str(channel.id),
        }
      : undefined,
    functionalMembers: Array.isArray(functional)
      ? functional.filter((m): m is string => typeof m === 'string')
      : [],
    memberIds: present.map((e) => e.state_key as string),
    memberCount: present.length,
    topic: str(state.find((e) => e.type === 'm.room.topic')?.content?.topic),
    ts,
  };
};

export type UnloadedCandidate = { roomId: string; name?: string; ts: number };

/**
 * Which not-loaded rooms to ask the server about, most promising first: rooms
 * m.direct lists under this user, then chats named like the person, then the
 * most recent. Capped — each one costs a small request.
 */
export const orderUnloadedCandidates = (
  candidates: UnloadedCandidate[],
  directForUser: Set<string>,
  displayName: string | undefined,
  limit: number
): string[] => {
  const score = (c: UnloadedCandidate): number => {
    if (directForUser.has(c.roomId)) return 2;
    return displayName && c.name === displayName ? 1 : 0;
  };
  return [...candidates]
    .sort((a, b) => score(b) - score(a) || b.ts - a.ts)
    .slice(0, limit)
    .map((c) => c.roomId);
};
