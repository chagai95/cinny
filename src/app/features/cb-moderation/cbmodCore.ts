// Connect Bern group moderation — the pure part (no React, no SDK), unit-tested from node
// (scripts/test-cb-moderation.mjs).
//
// The server ("cbmod", on-box) is the source of truth: which rooms are Connect Bern groups,
// who added / promoted whom, and it does the actual removal + redaction. The SHARED CONTRACT
// with the server and the Android app lives in ~/matrix-os/docs/cbmod-contract.md.
//
//   GET  /cbmod/groups                       -> the CB groups
//   GET  /cbmod/member?user_id=…[&room_id=…] -> per group: added_by, made_admin_by, …
//   POST /cbmod/remove {user_id, event_id|null, room_id|null, reason:"spam"[, force]}
//
// Only his main account may use it: any other account gets 403 and every CB control stays hidden.

export const CBMOD_DEFAULT_BASE = 'https://mx.chagai.website/cbmod';
/** Global account data: {"spam_alerts": bool} (absent = off). */
export const CBMOD_SETTINGS_TYPE = 'website.chagai.cbmod.settings';
/** Key inside an alert message's content. */
export const CBMOD_ALERT_KEY = 'website.chagai.cbmod.alert';
/** The private room the server posts alerts into (used when the server does not name its id). */
export const ALERT_ROOM_NAME = '🚨 Connect Bern spam alerts';
/** How long the Undo toast waits before the server is asked to remove someone. */
export const UNDO_MS = 5000;

export type CbGroup = {
  roomId: string;
  name: string;
  /** every network the room is bridged to (CB main: whatsapp + telegram) */
  networks?: string[];
};

export type CbAlert = {
  roomId: string;
  eventId: string;
  sender: string;
  senderName: string;
  groupName: string;
  score?: number;
  reason?: string;
  excerpt?: string;
  /** "spam" (above the filter's threshold) or "suspect" (lower) */
  level?: string;
  /** the filter already deleted the message */
  deleted?: boolean;
};

export type CbStint = {
  startedAt?: number;
  endedAt?: number;
  /** left | removed | banned | "removed (actor unknown, bridge sync)" | … */
  endedHow?: string;
  endedBy?: string;
  endedByName?: string;
};

export type CbMemberGroupInfo = {
  roomId: string;
  groupName: string;
  joinedAt?: number;
  addedBy?: string;
  addedByName?: string;
  addedHow?: string;
  admin: boolean;
  adminSince?: number;
  madeAdminBy?: string;
  madeAdminByName?: string;
  /** v1.1 — when they were added, also when the adder is unknown */
  addedAt?: number;
  /** v1.1 — "self-join-likely" | "link-or-room-directory" (a hint, never a fact) */
  joinMethodGuess?: string;
  /** v1.1 — the current membership is a return after a removal / leave */
  cameBack?: boolean;
  timesRemoved?: number;
  /** v1.1 previous_memberships: earlier, finished memberships, oldest first */
  stints?: CbStint[];
};

export type CbHistoryEntry = {
  ts?: number;
  roomId?: string;
  groupName?: string;
  /** added | joined | left | removed | made_admin | admin_removed */
  kind: string;
  by?: string;
  byName?: string;
  via?: string;
  detail?: string;
  /** v1.1 — an add / join after an earlier leave or removal in that group */
  returning?: boolean;
};

export type CbMemberInfo = {
  userId: string;
  displayName?: string;
  /** "+41…" for WhatsApp, "tg:<id>" for Telegram */
  networkId?: string;
  /** POST /remove would refuse this person (own account, bot, admin) */
  protected: boolean;
  protectedReason?: string;
  groups: CbMemberGroupInfo[];
  /** v1.1 — CB groups they are no longer in but were before */
  pastGroups: CbMemberGroupInfo[];
  history: CbHistoryEntry[];
};

export type CbRemoveGroupResult = {
  roomId: string;
  groupName: string;
  ok: boolean;
  /** e.g. "removed", "not_member", "error" — shown when not ok */
  status: string;
  error?: string;
};

export type CbRemoveResult = {
  ok: boolean;
  redacted: boolean | null;
  redactionError?: string;
  refused?: string;
  /** the server allows a second, explicit "remove anyway" (an admin, not his own account) */
  forceAllowed?: boolean;
  groups: CbRemoveGroupResult[];
};

const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() !== '' ? v : undefined;

const num = (v: unknown): number | undefined => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return undefined;
};

/** Timestamps may come as ms, seconds or ISO strings. Always returns ms. */
export const toMs = (v: unknown): number | undefined => {
  const s = str(v);
  if (s && !/^\d+(\.\d+)?$/.test(s)) {
    const t = Date.parse(s);
    return Number.isFinite(t) ? t : undefined;
  }
  const n = num(v);
  if (n === undefined || n <= 0) return undefined;
  return n < 1e12 ? Math.round(n * 1000) : n;
};

const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

const pick = (o: Record<string, unknown>, ...keys: string[]): unknown => {
  const key = keys.find((k) => o[k] !== undefined && o[k] !== null);
  return key === undefined ? undefined : o[key];
};

/**
 * Read an alert out of a message content. The alert is `content["website.chagai.cbmod.alert"]`;
 * a message whose msgtype IS that key with the fields at the top level is accepted too.
 * Returns undefined for anything that is not a complete alert (never throws).
 */
export const parseAlert = (content: unknown): CbAlert | undefined => {
  const c = obj(content);
  if (!c) return undefined;
  let a = obj(c[CBMOD_ALERT_KEY]);
  if (!a && c.msgtype === CBMOD_ALERT_KEY) a = c;
  if (!a) return undefined;
  const roomId = str(a.room_id);
  const eventId = str(a.event_id);
  const sender = str(a.sender);
  if (!roomId || !roomId.startsWith('!') || !sender || !sender.startsWith('@')) return undefined;
  if (!eventId || !eventId.startsWith('$')) return undefined;
  const score = num(a.score);
  return {
    roomId,
    eventId,
    sender,
    senderName: str(a.sender_name) ?? sender,
    groupName: str(a.group_name) ?? roomId,
    score,
    reason: str(a.reason),
    excerpt: str(pick(a, 'excerpt', 'body', 'text') as string),
    level: str(a.level),
    deleted: a.deleted === true,
  };
};

/** "0.93" → "93 %", 7 → "7" (scores above 1 are shown as they are). */
export const formatScore = (score: number | undefined): string | undefined => {
  if (score === undefined) return undefined;
  if (score >= 0 && score <= 1) return `${Math.round(score * 100)} %`;
  return String(Math.round(score * 10) / 10);
};

/** /cbmod/groups → list. Accepts {groups:[…]} or a bare array; items {room_id, name}. */
export const parseGroups = (data: unknown): CbGroup[] => {
  const o = obj(data);
  let list: unknown[] = [];
  if (Array.isArray(data)) list = data;
  else if (o && Array.isArray(o.groups)) list = o.groups;
  const out: CbGroup[] = [];
  list.forEach((item: unknown) => {
    if (typeof item === 'string' && item.startsWith('!')) {
      out.push({ roomId: item, name: item });
      return;
    }
    const g = obj(item);
    const roomId = g && str(pick(g, 'room_id', 'roomId'));
    if (!g || !roomId || !roomId.startsWith('!')) return;
    const networks = Array.isArray(g.networks)
      ? (g.networks as unknown[]).filter((n): n is string => typeof n === 'string')
      : undefined;
    out.push({
      roomId,
      name: str(pick(g, 'name', 'group_name')) ?? roomId,
      ...(networks ? { networks } : {}),
    });
  });
  return out;
};

/** The alert room id, when /cbmod/groups names it ({alert_room_id} / {alerts_room_id}). */
export const parseAlertRoomId = (data: unknown): string | undefined => {
  const o = obj(data);
  const id = o && str(pick(o, 'alert_room_id', 'alerts_room_id', 'alert_room'));
  return id && id.startsWith('!') ? id : undefined;
};

/**
 * Anyone can post a message with alert-shaped content, so the card (and its remove button) is
 * shown only in the real alert room: the id the server named, else a small private room with
 * exactly the alert room's name. And the flagged message must be in a known CB group.
 */
export const isTrustedAlert = (p: {
  alert: CbAlert;
  inRoomId: string;
  inRoomName?: string;
  inRoomJoined: number;
  alertRoomId?: string;
  groups?: Set<string>;
}): boolean => {
  const roomOk = p.alertRoomId
    ? p.inRoomId === p.alertRoomId
    : p.inRoomName === ALERT_ROOM_NAME && p.inRoomJoined > 0 && p.inRoomJoined <= 3;
  if (!roomOk) return false;
  return !p.groups || p.groups.size === 0 || p.groups.has(p.alert.roomId);
};

export const groupSet = (groups: CbGroup[]): Set<string> => new Set(groups.map((g) => g.roomId));

/** Is this room a Connect Bern group? Unknown list (not loaded / not allowed) = no. */
export const isCbGroup = (roomId: string | undefined, groups: Set<string> | undefined): boolean =>
  !!roomId && !!groups && groups.has(roomId);

/** A contract "person": {user_id, display_name|null} (a bare user id string is accepted too). */
export const parsePerson = (v: unknown): { id?: string; name?: string } => {
  if (typeof v === 'string') return v.startsWith('@') ? { id: v } : {};
  const p = obj(v);
  if (!p) return {};
  const id = str(p.user_id);
  return { id: id && id.startsWith('@') ? id : undefined, name: str(p.display_name) };
};

/** /cbmod/member → normalised info (contract § 2). */
export const parseMember = (userId: string, data: unknown): CbMemberInfo => {
  const o = obj(data) ?? {};
  const parseGroupList = (list: unknown): CbMemberGroupInfo[] => {
    const out: CbMemberGroupInfo[] = [];
    (Array.isArray(list) ? list : []).forEach((item: unknown) => {
      const g = obj(item);
      const roomId = g && str(g.room_id);
      if (!g || !roomId) return;
      out.push({
        roomId,
        groupName: str(pick(g, 'group_name', 'name')) ?? roomId,
        joinedAt: toMs(g.joined_at),
        addedBy: parsePerson(g.added_by).id,
        addedByName: parsePerson(g.added_by).name ?? str(g.added_by_name),
        addedHow: str(g.added_how),
        admin: g.admin === true || g.admin === 'true',
        adminSince: toMs(g.admin_since),
        madeAdminBy: parsePerson(g.made_admin_by).id,
        madeAdminByName: parsePerson(g.made_admin_by).name ?? str(g.made_admin_by_name),
        addedAt: toMs(g.added_at),
        joinMethodGuess: str(g.join_method_guess),
        cameBack: g.came_back === true,
        timesRemoved: num(g.times_removed),
        stints: (Array.isArray(g.previous_memberships) ? g.previous_memberships : [])
          .map((x: unknown) => obj(x))
          .filter((x): x is Record<string, unknown> => !!x)
          .map((x) => ({
            startedAt: toMs(x.started_at) ?? toMs(x.added_at) ?? toMs(x.joined_at),
            endedAt: toMs(x.ended_at),
            endedHow: str(x.ended_how),
            endedBy: parsePerson(x.ended_by).id,
            endedByName: parsePerson(x.ended_by).name,
          })),
      });
    });
    return out;
  };
  const groups = parseGroupList(pick(o, 'groups', 'memberships'));
  const pastGroups = parseGroupList(o.past_groups);
  const history: CbHistoryEntry[] = [];
  (Array.isArray(o.history) ? o.history : []).forEach((item: unknown) => {
    const h = obj(item);
    const kind = h && str(h.kind);
    if (!h || !kind) return;
    const by = parsePerson(h.by);
    history.push({
      ts: toMs(h.ts),
      roomId: str(h.room_id),
      groupName: str(h.group_name),
      kind,
      by: by.id,
      byName: by.name,
      via: str(h.via),
      detail: str(h.detail),
      returning: h.returning === true,
    });
  });
  return {
    userId: str(o.user_id) ?? userId,
    displayName: str(o.display_name),
    networkId: str(o.network_id),
    protected: o.protected === true,
    protectedReason: str(o.protected_reason),
    groups,
    pastGroups,
    history,
  };
};

const OK_STATUSES = new Set(['removed', 'kicked', 'ok', 'done', 'success', 'left']);
const okStatus = (s: string): boolean => OK_STATUSES.has(s.toLowerCase());

/** POST /cbmod/remove → normalised result. Accepts {results:[…]} or {groups:[…]}. */
export const parseRemoveResult = (data: unknown): CbRemoveResult => {
  const o = obj(data) ?? {};
  const list = pick(o, 'results', 'groups');
  const groups: CbRemoveGroupResult[] = [];
  (Array.isArray(list) ? list : []).forEach((item) => {
    const g = obj(item);
    if (!g) return;
    const roomId = str(g.room_id) ?? '';
    let status = str(g.status) ?? str(g.result);
    if (!status) {
      if (g.removed === true || g.ok === true) status = 'removed';
      else status = g.removed === false || g.ok === false ? 'failed' : 'unknown';
    }
    let ok: boolean;
    if (typeof g.removed === 'boolean') ok = g.removed;
    else if (typeof g.ok === 'boolean') ok = g.ok;
    else ok = okStatus(status);
    groups.push({
      roomId,
      groupName: str(pick(g, 'group_name', 'name')) ?? roomId,
      ok,
      status,
      error: str(pick(g, 'error', 'message')),
    });
  });
  let redacted: boolean | null = null;
  if (typeof o.redacted === 'boolean') redacted = o.redacted;
  // a 409 body {"error":"protected","reason":…,"force_allowed":…} is passed in as-is
  const refused =
    str(pick(o, 'refused', 'refusal')) ??
    (o.error === 'protected' ? str(o.reason) ?? 'This person is protected' : undefined);
  const ok =
    typeof o.ok === 'boolean' ? o.ok : !refused && groups.length > 0 && groups.every((g) => g.ok);
  return {
    ok,
    redacted,
    redactionError: str(o.redaction_error),
    refused,
    forceAllowed: o.force_allowed === true,
    groups,
  };
};

export type ResultSummary = {
  tone: 'success' | 'partial' | 'failure';
  title: string;
  lines: string[];
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const statusText = (g: CbRemoveGroupResult): string => {
  if (g.ok) return 'removed';
  const s = g.status.toLowerCase();
  if (s === 'not_member' || s === 'not_in_room' || s === 'not_joined') return 'was not in it';
  return g.error ? `failed: ${g.error}` : `failed (${g.status})`;
};

/** What the result panel shows, in plain words. */
export const summarizeRemoveResult = (name: string, r: CbRemoveResult): ResultSummary => {
  if (r.refused) {
    const lines = [`Not removed: ${r.refused}.`];
    if (r.forceAllowed) lines.push('You can remove them anyway.');
    return { tone: 'failure', title: `${name} was not removed`, lines };
  }
  const removed = r.groups.filter((g) => g.ok);
  const notMember = r.groups.filter((g) => !g.ok && /^not_/.test(g.status.toLowerCase()));
  const failed = r.groups.filter((g) => !g.ok && !notMember.includes(g));
  let deleted = 'No message to delete.';
  if (r.redacted === true) deleted = 'The message was deleted.';
  else if (r.redacted === false)
    deleted = r.redactionError
      ? `The message could NOT be deleted (${r.redactionError}).`
      : 'The message could NOT be deleted.';
  const lines = [deleted, ...r.groups.map((g) => `${g.groupName}: ${statusText(g)}`)];
  let tone: ResultSummary['tone'] = 'success';
  if (failed.length > 0 || r.redacted === false) tone = removed.length > 0 ? 'partial' : 'failure';
  let title: string;
  if (removed.length > 0)
    title = `${name} removed from ${plural(removed.length, 'group', 'groups')}`;
  else if (failed.length > 0) title = `${name} could not be removed`;
  else title = `${name} was not in any Connect Bern group`;
  if (failed.length > 0 && removed.length > 0) title += ` (${failed.length} failed)`;
  return { tone, title, lines };
};

/** "Added by Anna · 3 Dec 2026" / "Added by unknown" — what the member panel shows. */
export const describeAdded = (
  g: CbMemberGroupInfo,
  nameOf: (userId: string) => string,
  date: (ms: number) => string
): string => {
  const who = g.addedByName ?? (g.addedBy ? nameOf(g.addedBy) : undefined);
  let text: string;
  if (who) text = `Added by ${who}`;
  else if (g.addedHow === 'join' || g.joinMethodGuess === 'link-or-room-directory')
    text = 'Joined by themselves (invite link or open group)';
  else if (g.joinMethodGuess === 'self-join-likely')
    text = 'Probably joined by themselves via the invite link (WhatsApp does not confirm)';
  else if (g.addedHow === 'bridge-sync')
    text = 'Synced from WhatsApp/Telegram — who added them is unknown';
  else text = 'How they got in: unknown';
  const when = g.joinedAt ?? g.addedAt;
  return when ? `${text} · ${date(when)}` : text;
};

export const describeAdmin = (
  g: CbMemberGroupInfo,
  nameOf: (userId: string) => string,
  date: (ms: number) => string
): string | undefined => {
  if (!g.admin) return undefined;
  const who = g.madeAdminByName ?? (g.madeAdminBy ? nameOf(g.madeAdminBy) : undefined);
  const text = `Made admin by ${who ?? 'unknown'}`;
  return g.adminSince ? `${text} · ${date(g.adminSince)}` : text;
};

// ---- Undo timer ---------------------------------------------------------------------------

export type Timers = {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

export type UndoTimer = {
  /** Start the countdown. A second call while pending or after firing does nothing. */
  start: () => boolean;
  /** Cancel. Returns true when it was still pending (i.e. nothing was sent). */
  undo: () => boolean;
  state: () => 'idle' | 'pending' | 'fired' | 'undone';
};

/**
 * `action` runs exactly once, `ms` after start(), unless undo() came first.
 * Double clicks, a second start() and an undo() after firing are all harmless.
 */
export const createUndoTimer = (
  action: () => void,
  ms: number = UNDO_MS,
  timers: Timers = {
    setTimeout: (fn, t) => globalThis.setTimeout(fn, t),
    clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
  }
): UndoTimer => {
  let st: 'idle' | 'pending' | 'fired' | 'undone' = 'idle';
  let handle: unknown;
  return {
    start: () => {
      if (st !== 'idle') return false;
      st = 'pending';
      handle = timers.setTimeout(() => {
        if (st !== 'pending') return;
        st = 'fired';
        action();
      }, ms);
      return true;
    },
    undo: () => {
      if (st !== 'pending') return false;
      st = 'undone';
      timers.clearTimeout(handle);
      return true;
    },
    state: () => st,
  };
};

/** Server answer → should the CB controls be shown at all? */
export type CbAccess = 'unknown' | 'allowed' | 'forbidden' | 'error';
export const accessFromStatus = (status: number): CbAccess => {
  if (status >= 200 && status < 300) return 'allowed';
  if (status === 401 || status === 403) return 'forbidden';
  return 'error';
};
export const showCbControls = (access: CbAccess): boolean => access === 'allowed';

/** Global account data → spam_alerts on? Missing / unreadable = ON (contract § 4). */
export const readSpamAlerts = (content: unknown): boolean => obj(content)?.spam_alerts !== false;

const KIND_TEXT: Record<string, string> = {
  added: 'added',
  joined: 'joined',
  left: 'left',
  removed: 'removed',
  made_admin: 'made admin',
  admin_removed: 'admin rights taken away',
};

/** One history line: "3 Dec 2026 · Main — added by Anna". */
export const describeHistory = (
  h: CbHistoryEntry,
  nameOf: (userId: string) => string,
  date: (ms: number) => string
): string => {
  const what = KIND_TEXT[h.kind] ?? h.kind.replace(/_/g, ' ');
  const who = h.byName ?? (h.by ? nameOf(h.by) : undefined);
  const parts = [h.ts ? date(h.ts) : undefined, h.groupName].filter(Boolean).join(' · ');
  const tail = `${what}${who ? ` by ${who}` : ''}${h.detail ? ` (${h.detail})` : ''}`;
  return parts ? `${parts} — ${tail}` : tail;
};

const IN_KINDS = new Set(['added', 'joined']);
const OUT_KINDS = new Set(['left', 'removed']);

/**
 * One group's story, oldest first: every add / join / leave / removal / admin change from the
 * history, with "came back" marked on an add or join that follows a removal or a leave.
 */
export type TimelineRow = {
  ts?: number;
  /** "date — what (detail)", the line as shown */
  text: string;
  /** how we know: "WhatsApp told us who", "synced by the bridge, adder unknown", … */
  how: string;
};

const NET_NAME: Record<string, string> = {
  whatsapp: 'WhatsApp',
  telegram: 'Telegram',
  signal: 'Signal',
};

/** The small "how we know" label of one history entry. */
export const howKnown = (h: CbHistoryEntry): string => {
  const net = h.via ? NET_NAME[h.via] : undefined;
  if (h.via === 'bridge-sync') return 'synced by the bridge, adder unknown';
  if (h.by || h.via === 'matrix') return net ? `${net} told us who` : 'recorded in Matrix';
  if (net) return `${net} did not say who`;
  return 'not recorded';
};

const removalBy = (h: CbHistoryEntry, who: string | undefined, mine: Set<string>): string => {
  const byMe = !!h.by && mine.has(h.by);
  if (byMe && h.via && NET_NAME[h.via]) return `by you on your phone (${NET_NAME[h.via]})`;
  if (byMe) return 'by you here (this tool / a Matrix app)';
  return who ? `by ${who}` : 'by unknown';
};

/**
 * One group's story, oldest first: every add / join / leave / removal / admin change from the
 * history, with "came back" marked on an add or join that follows a removal or a leave.
 * `mine` = his own accounts: a removal by him over WhatsApp is "by you on your phone",
 * one done in Matrix is "by you here (this tool / a Matrix app)".
 */
export const groupTimelineRows = (
  history: CbHistoryEntry[],
  roomId: string,
  nameOf: (userId: string) => string,
  date: (ms: number) => string,
  mine: Set<string> = new Set()
): TimelineRow[] => {
  const rows = history.filter((h) => h.roomId === roomId);
  // undated entries keep their order, at the end
  const dated = rows.filter((h) => h.ts).sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0));
  const ordered = [...dated, ...rows.filter((h) => !h.ts)];
  let wasOut = false;
  return ordered.map((h) => {
    const who = h.byName ?? (h.by ? nameOf(h.by) : undefined);
    let what: string;
    if (h.kind === 'added') what = who ? `added by ${who}` : 'added (by unknown)';
    else if (h.kind === 'joined' && h.detail === 'accepted invite')
      // the Matrix side of an add (the ghost accepts the invite): not a join of their own
      what = 'joined (accepted the add)';
    else if (h.kind === 'joined')
      what =
        h.via === 'bridge-sync'
          ? 'joined via WhatsApp/Telegram sync (who added them is unknown)'
          : 'joined by themselves';
    else if (h.kind === 'removed') what = `removed ${removalBy(h, who, mine)}`;
    else if (h.kind === 'left') what = 'left by themselves';
    else if (h.kind === 'made_admin') what = `made admin by ${who ?? 'unknown'}`;
    else if (h.kind === 'admin_removed') what = `admin rights taken away by ${who ?? 'unknown'}`;
    else what = h.kind.replace(/_/g, ' ');
    if (IN_KINDS.has(h.kind) && (wasOut || h.returning)) what = `came back — ${what}`;
    if (OUT_KINDS.has(h.kind)) wasOut = true;
    if (IN_KINDS.has(h.kind)) wasOut = false;
    const detail =
      h.detail &&
      h.kind !== 'made_admin' &&
      h.kind !== 'admin_removed' &&
      h.detail !== 'accepted invite'
        ? ` (${h.detail})`
        : '';
    return {
      ts: h.ts,
      text: `${h.ts ? date(h.ts) : 'date unknown'} — ${what}${detail}`,
      how: howKnown(h),
    };
  });
};

/** The timeline as plain lines. */
export const groupTimeline = (
  history: CbHistoryEntry[],
  roomId: string,
  nameOf: (userId: string) => string,
  date: (ms: number) => string,
  mine?: Set<string>
): string[] => groupTimelineRows(history, roomId, nameOf, date, mine).map((r) => r.text);

/**
 * The plain summary at the top of a member's view:
 *   First joined · Current membership since · Removed before · Left by themselves · Admin
 */
export const memberSummary = (p: {
  info: CbMemberInfo;
  roomId: string;
  /** networks per CB group (from /groups): admin is not visible where Telegram owns power levels */
  groupNetworks: Map<string, string[] | undefined>;
  nameOf: (userId: string) => string;
  date: (ms: number) => string;
  mine?: Set<string>;
}): string[] => {
  const { info, roomId, nameOf, date } = p;
  const mine = p.mine ?? new Set<string>();
  const all = [...info.groups, ...info.pastGroups];
  const nameOfGroup = (id?: string, fallback?: string) =>
    fallback ?? all.find((g) => g.roomId === id)?.groupName ?? id ?? 'unknown group';
  const when = (ts?: number) => (ts ? date(ts) : 'date unknown');
  const lines: string[] = [];

  // first joined: the earliest start we know of, in any CB group
  const starts: { ts: number; name: string }[] = [];
  all.forEach((g) => {
    const t = g.addedAt ?? g.joinedAt;
    if (t) starts.push({ ts: t, name: g.groupName });
    (g.stints ?? []).forEach((st) => {
      if (st.startedAt) starts.push({ ts: st.startedAt, name: g.groupName });
    });
  });
  info.history.forEach((h) => {
    if (h.ts && IN_KINDS.has(h.kind))
      starts.push({ ts: h.ts, name: nameOfGroup(h.roomId, h.groupName) });
  });
  starts.sort((a, b) => a.ts - b.ts);
  lines.push(
    starts.length
      ? `First joined ${date(starts[0].ts)} (${starts[0].name})`
      : 'First joined: unknown'
  );

  // the current membership in this group
  const here = info.groups.find((g) => g.roomId === roomId);
  if (here) {
    const who = here.addedByName ?? (here.addedBy ? nameOf(here.addedBy) : undefined);
    let adder: string;
    if (who) adder = `added by ${who}`;
    else if (here.addedHow === 'join') adder = 'joined by themselves';
    else if (here.joinMethodGuess === 'self-join-likely')
      adder = 'probably joined by themselves via the invite link (WhatsApp does not confirm)';
    else if (here.addedHow === 'bridge-sync') adder = 'adder unknown (synced by the bridge)';
    else adder = 'adder unknown (never recorded)';
    lines.push(
      `Current membership since ${when(here.addedAt ?? here.joinedAt)}, ${adder}${
        here.cameBack ? ' — came back after an earlier membership' : ''
      }`
    );
  } else {
    lines.push('Not in this group right now');
  }

  // removed before: the history, else the earlier memberships
  const removals = info.history
    .filter((h) => h.kind === 'removed')
    .map((h) => {
      const who = h.byName ?? (h.by ? nameOf(h.by) : undefined);
      return `${when(h.ts)}, ${nameOfGroup(h.roomId, h.groupName)}, ${removalBy(h, who, mine)}`;
    });
  if (removals.length === 0) {
    all.forEach((g) =>
      (g.stints ?? []).forEach((st) => {
        if (!st.endedHow || !/^(removed|banned)/.test(st.endedHow)) return;
        const who = st.endedByName ?? (st.endedBy ? nameOf(st.endedBy) : 'unknown');
        removals.push(`${when(st.endedAt)}, ${g.groupName}, by ${who}`);
      })
    );
  }
  lines.push(
    removals.length ? `Removed before: yes — ${removals.join('; ')}` : 'Removed before: no'
  );

  const leaves = info.history.filter((h) => h.kind === 'left');
  lines.push(
    leaves.length
      ? `Left by themselves: ${leaves
          .map((h) => `${when(h.ts)} (${nameOfGroup(h.roomId, h.groupName)})`)
          .join(', ')}`
      : 'Left by themselves: never'
  );

  // admin in this group
  if (here?.admin) {
    const who = here.madeAdminByName ?? (here.madeAdminBy ? nameOf(here.madeAdminBy) : 'unknown');
    lines.push(
      `Admin: made admin by ${who}${here.adminSince ? ` on ${date(here.adminSince)}` : ''}`
    );
  } else if (p.groupNetworks.get(roomId)?.includes('telegram')) {
    lines.push('Admin: not visible in this group (its WhatsApp admins are not shown here)');
  } else {
    const before = info.history.some((h) => h.kind === 'made_admin' && h.roomId === roomId);
    lines.push(before ? 'Admin: not any more (was admin before)' : 'Admin: never');
  }
  return lines;
};
