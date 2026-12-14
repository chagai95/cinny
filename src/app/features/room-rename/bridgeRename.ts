// Rename a chat from the pencil next to its name — also in bridged chats where he has no rights.
//
// Pure rules, no React and no SDK, so the unit test (scripts/test-room-rename.mjs) runs them as
// they are. The Android app (Matrix Chat) and FluffyChat implement the same spec:
//
//   1. He may already set m.room.name  -> set it.
//   2. He may not, and one of his bridge bots is in the chat with more power than him
//      -> ask that bridge to raise him with its admin command `set-pl`, wait until the new
//         power levels arrive, then set the name.
//      `set-pl` is a bridgev2 (mautrix-go, bridgev2/matrix/cmdadmin.go) admin-only command that
//      only works for a portal room. It is sent from his bot chat (management room) as
//      `<prefix> doin <portal> set-pl <me> <level>` so nothing appears in the contact's chat;
//      without a bot chat it is sent in the portal itself as `<prefix> set-pl <me> <level>`.
//      Commands are never bridged to the remote network. On success the bot says nothing.
//   3. No bridge bot -> the usual "you can't rename this chat".
//
// The level asked for is 100 when the bot is above 100 (bridges run at 9001, or as room creator);
// when the bot is exactly at 100 (the Meta bridges), one below the bot, so the bridge can still
// manage him later (Matrix forbids changing the level of someone at your own level).

export type PowerLevelsLike = {
  users?: Record<string, number>;
  users_default?: number;
  events?: Record<string, number>;
  state_default?: number;
};

/** Bridge bot localpart -> command prefix, as configured on chagai.website. */
export const BRIDGE_BOTS: Record<string, string> = {
  whatsappbot: '!wa',
  telegrambot: '!tg',
  signalbot: '!signal',
  messengerbot: '!fb',
  instagrambot: '!ig',
  linkedinbot: '!linkedin',
  msteamsbot: '!msteams',
};

/** Effectively infinite: room creators in room version 12+. */
export const CREATOR_LEVEL = Number.MAX_SAFE_INTEGER;

export const userLevel = (
  pl: PowerLevelsLike | undefined,
  userId: string,
  creators?: Set<string>
): number => {
  if (creators?.has(userId)) return CREATOR_LEVEL;
  const v = pl?.users?.[userId];
  if (typeof v === 'number') return v;
  return typeof pl?.users_default === 'number' ? pl.users_default : 0;
};

export const nameLevel = (pl: PowerLevelsLike | undefined): number => {
  const v = pl?.events?.['m.room.name'];
  if (typeof v === 'number') return v;
  if (typeof pl?.state_default === 'number') return pl.state_default;
  return pl ? 50 : 0;
};

export const canSetName = (
  pl: PowerLevelsLike | undefined,
  userId: string,
  creators?: Set<string>
): boolean => userLevel(pl, userId, creators) >= nameLevel(pl);

const localpart = (userId: string): string => userId.slice(1).split(':')[0];
const serverOf = (userId: string): string => userId.slice(userId.indexOf(':') + 1);

/** Is one of his bridge bots in this chat (whatever its rights)? */
export const hasBridgeBot = (joinedMemberIds: string[], myUserId: string): boolean =>
  joinedMemberIds.some((id) => !!BRIDGE_BOTS[localpart(id)] && serverOf(id) === serverOf(myUserId));

export type BridgeBot = { botId: string; prefix: string; botLevel: number };

/**
 * The bridge bot in this chat that can raise him: a known bot on HIS homeserver, joined, with a
 * level above both his own and the one m.room.name needs. Highest level wins.
 */
export const findBridgeBot = (
  joinedMemberIds: string[],
  myUserId: string,
  pl: PowerLevelsLike | undefined,
  creators?: Set<string>
): BridgeBot | undefined => {
  const myServer = serverOf(myUserId);
  const mine = userLevel(pl, myUserId, creators);
  const need = nameLevel(pl);
  let best: BridgeBot | undefined;
  joinedMemberIds.forEach((id) => {
    const prefix = BRIDGE_BOTS[localpart(id)];
    if (!prefix || serverOf(id) !== myServer) return;
    const botLevel = userLevel(pl, id, creators);
    if (botLevel <= mine || botLevel < need) return;
    if (!best || botLevel > best.botLevel) best = { botId: id, prefix, botLevel };
  });
  return best;
};

/** The level to ask the bridge for (see the header). */
export const targetLevel = (botLevel: number, need: number): number => {
  if (botLevel > 100) return Math.max(100, need);
  return Math.max(need, botLevel - 1);
};

/** The exact command text. managementRoom = sent from his bot chat (uses `doin`). */
export const setPlCommand = (
  prefix: string,
  portalRoomId: string,
  userId: string,
  level: number,
  fromManagementRoom: boolean
): string =>
  fromManagementRoom
    ? `${prefix} doin ${portalRoomId} set-pl ${userId} ${level}`
    : `${prefix} set-pl ${userId} ${level}`;

/**
 * His chat with the bot (the bridge's management room): one of m.direct[bot] where exactly he and
 * the bot are joined. `joinedOf(roomId)` returns the joined members or undefined if unknown.
 */
export const pickManagementRoom = (
  directRoomIds: string[] | undefined,
  botId: string,
  myUserId: string,
  joinedOf: (roomId: string) => string[] | undefined
): string | undefined =>
  (directRoomIds ?? []).find((rid) => {
    const joined = joinedOf(rid);
    return !!joined && joined.length === 2 && joined.includes(botId) && joined.includes(myUserId);
  });

/** Plain-language error for the dialog. */
export const RENAME_ERRORS = {
  noRights:
    "You don't have the rights to rename this chat, and no bridge here can give them to you.",
  bridgeRefused: (bot: string) =>
    `The bridge (${bot}) did not give you the rights in time. It may not list you as a bridge admin.`,
};
