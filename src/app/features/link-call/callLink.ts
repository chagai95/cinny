// A chat's "Call link" and the events of a call that meets on it. PURE rules, no SDK, no React.
//
// Shared spec with the Matrix Chat Android app (element-x-android docs/chagai/CALL-LINK.md,
// `CallLinkRules.kt` + `LinkCall.kt`): same storage, same classic call events, same contents,
// so phones on chagai.50+ ring and answer without any change.

export const CALL_LINK_TYPE = 'website.chagai.call_link';

export const CALL_INVITE = 'm.call.invite';
export const CALL_ANSWER = 'm.call.answer';
export const CALL_REJECT = 'm.call.reject';
export const CALL_HANGUP = 'm.call.hangup';
export const CALL_SELECT_ANSWER = 'm.call.select_answer';
export const CALL_REPLY_TYPES: readonly string[] = [CALL_ANSWER, CALL_REJECT, CALL_HANGUP];

/** How long it rings (and the invite's `lifetime`). */
export const LIFETIME_MS = 60_000;
/** How often the server is asked for the other side's reply. */
export const POLL_MS = 1_500;

const PLACEHOLDER_SDP =
  'v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=call link\r\nt=0 0\r\n' +
  'm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nc=IN IP4 0.0.0.0\r\na=inactive\r\n';

const LINK_REG = /^(https?):\/\/([^/?#\s:@]+)(:\d{1,5})?([/?#].*)?$/i;

/** What is stored -> a web link that may be opened, or undefined. Only http(s); a bare host gets https. */
export const normalizeCallLink = (input: unknown): string | undefined => {
  if (typeof input !== 'string') return undefined;
  const text = input.trim();
  if (!text || /\s/.test(text)) return undefined;
  if (!/^https?:\/\//i.test(text) && text.includes('://')) return undefined;
  const m = LINK_REG.exec(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  if (!m) return undefined;
  const [, scheme, host, port = '', rest = ''] = m;
  if (!host.includes('.') || host.startsWith('.') || host.endsWith('.')) return undefined;
  return `${scheme.toLowerCase()}://${host.toLowerCase()}${port}${rest}`;
};

type Content = Record<string, unknown>;
const asContent = (value: unknown): Content | undefined =>
  typeof value === 'object' && value !== null ? (value as Content) : undefined;

/** The link in a `{"url": …}` document (`{}` = cleared). */
export const linkOfContent = (content: unknown): string | undefined =>
  normalizeCallLink(asContent(content)?.url);

/** The link an `m.call.invite` carries. */
export const linkOfInvite = (content: unknown): string | undefined =>
  linkOfContent(asContent(content)?.[CALL_LINK_TYPE]);

/** His own setting, else the chat's shared one, else the link the other person's calls carry. */
export const effectiveCallLink = (
  mine: unknown,
  shared: unknown,
  theirs?: string
): string | undefined => linkOfContent(mine) ?? linkOfContent(shared) ?? normalizeCallLink(theirs);

/** "https://meet.example.org/x/#config…" -> "meet.example.org/x" */
export const displayCallLink = (url: string): string =>
  url.replace(/^https?:\/\/|[?#].*$/gi, '').replace(/\/+$/, '');

const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
export const randomToken = (length: number): string =>
  Array.from(crypto.getRandomValues(new Uint32Array(length)), (n) => CHARS[n % CHARS.length]).join(
    ''
  );

export const newCallId = (now: number): string => `mclink${now.toString(36)}${randomToken(8)}`;

export const inviteContent = (callId: string, partyId: string, link: string) => ({
  call_id: callId,
  party_id: partyId,
  version: '1',
  lifetime: LIFETIME_MS,
  offer: { type: 'offer', sdp: PLACEHOLDER_SDP },
  [CALL_LINK_TYPE]: { url: link },
});

export type HangupReason = 'user_hangup' | 'invite_timeout';

export const hangupContent = (callId: string, partyId: string, reason: HangupReason) => ({
  call_id: callId,
  party_id: partyId,
  version: '1',
  reason,
});

export const selectAnswerContent = (callId: string, partyId: string, selected: string) => ({
  call_id: callId,
  party_id: partyId,
  version: '1',
  selected_party_id: selected,
});

export type CallEvent = { type?: unknown; sender?: unknown; content?: unknown };

export type CallReply =
  | { kind: 'answered'; partyId?: string }
  | { kind: 'declined' }
  | { kind: 'hungup' };

/**
 * What the other side did with call `callId`. Only other people's events for exactly this call
 * count: not his own phone's, not an older call's. An answer wins over whatever came with it.
 */
export const replyToCall = (
  events: CallEvent[],
  callId: string,
  me: string
): CallReply | undefined => {
  const replies = events.filter(
    (e) =>
      typeof e.sender === 'string' && e.sender !== me && asContent(e.content)?.call_id === callId
  );
  const answer = replies.find((e) => e.type === CALL_ANSWER);
  if (answer) {
    const partyId = asContent(answer.content)?.party_id;
    return { kind: 'answered', partyId: typeof partyId === 'string' ? partyId : undefined };
  }
  if (replies.some((e) => e.type === CALL_REJECT)) return { kind: 'declined' };
  if (replies.some((e) => e.type === CALL_HANGUP)) return { kind: 'hungup' };
  return undefined;
};

/** The link in the newest invite (events newest first) from someone else. */
export const newestLinkFromOthers = (events: CallEvent[], me: string): string | undefined =>
  events
    .filter((e) => e.type === CALL_INVITE && typeof e.sender === 'string' && e.sender !== me)
    .map((e) => linkOfInvite(e.content))
    .find((link) => link !== undefined);
