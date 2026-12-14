// "New number": type a phone number, the WhatsApp bridge starts (or finds) the chat, we open it.
//
// Pure rules only (no React, no SDK) so scripts/test-wa-new-number.mjs runs them as they are.
//
// Bridge facts (mautrix-whatsapp v0.2610 = bridgev2, bridgev2/commands/startchat.go):
//   - command `start-chat <identifier>`, alias `pm`. On chagai.website it is sent as
//     `!wa pm +41…` into his chat with @whatsappbot (m.direct), the same way he has done by hand.
//   - the bot answers with an m.notice in that chat (no reply relation), one of:
//       "Created chat with … : [name](https://matrix.to/#/!room:server)"
//       "You already have a direct chat with … at [name](https://matrix.to/#/!room:server)"
//       "Failed to resolve identifier: the server said +41… is not on WhatsApp"
//       "Failed to resolve identifier: <other error>"   /   "Identifier <code>…</code> not found"
//       "You're not logged in" / "Unknown command, …" / "Usage: …"
//   - the same chat also carries "State update for +41…: CONNECTED" notices — ignored.
// Bot text is untrusted: only fixed patterns are matched, the room id is taken from a matrix.to link.

export const WA_PREFIX = '!wa';
export const WA_BOT_LOCALPART = 'whatsappbot';

export type NumberResult = { e164: string } | { error: string };

/**
 * Turn whatever he typed into +<country><number>.
 *   "+41 79 123 45 67", "0041791234567" -> as written
 *   "079 123 45 67" (leading 0)         -> Swiss: +41 79…
 *   "79 123 45 67" (9 digits, no 0)     -> Swiss: +41 79…
 *   "41791234567" (longer, no 0)        -> taken as already having the country code
 */
export function normalizeNumber(raw: string): NumberResult {
  const trimmed = (raw ?? '').trim();
  const plus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D+/g, '');
  if (!digits) return { error: 'Type a phone number.' };
  let full: string;
  if (plus) full = digits;
  else if (digits.startsWith('00')) full = digits.slice(2);
  else if (digits.startsWith('0')) full = `41${digits.slice(1)}`;
  else if (digits.length === 9) full = `41${digits}`;
  else full = digits;
  if (full.length < 8 || full.length > 15) {
    return { error: "That doesn't look like a full phone number." };
  }
  if (full.startsWith('41') && full.length !== 11) {
    return { error: 'A Swiss number has 9 digits after +41 (e.g. +41 79 123 45 67).' };
  }
  return { e164: `+${full}` };
}

/** "+41791234567" -> "+41 79 123 45 67" (Swiss), otherwise "+<cc> <rest>" (just for the preview). */
export function prettyNumber(e164: string): string {
  const m = e164.match(/^\+41(\d{2})(\d{3})(\d{2})(\d{2})$/);
  if (m) return `+41 ${m[1]} ${m[2]} ${m[3]} ${m[4]}`;
  return e164;
}

export const startChatCommand = (e164: string): string => `${WA_PREFIX} pm ${e164}`;

export type BridgeReply =
  | { kind: 'room'; roomId: string; created: boolean }
  | { kind: 'not-on-whatsapp'; text: string }
  | { kind: 'failed'; text: string };

/** Room id from the first matrix.to link in the text (plain or %-encoded). */
export function roomIdFromLink(text: string): string | undefined {
  const m = text.match(/matrix\.to\/#\/(?:!|%21)([^\s"'<>)\]/?]+)/i);
  if (!m) return undefined;
  let rest: string;
  try {
    rest = decodeURIComponent(m[1]);
  } catch {
    return undefined;
  }
  return /^[A-Za-z0-9._~=+-]+(:[A-Za-z0-9.-]+(:\d+)?)?$/.test(rest) ? `!${rest}` : undefined;
}

/** What the bot's message means for us; undefined = not an answer to start-chat (keep waiting). */
export function classifyBridgeReply(body: string, formattedBody?: string): BridgeReply | undefined {
  const text = (body ?? '').trim();
  const low = text.toLowerCase();
  if (!text || low.startsWith('state update')) return undefined;
  const created = low.startsWith('created chat with');
  if (created || low.startsWith('you already have a direct chat with')) {
    const roomId = roomIdFromLink(text) ?? roomIdFromLink(formattedBody ?? '');
    if (roomId) return { kind: 'room', roomId, created };
    return { kind: 'failed', text };
  }
  if (low.includes('is not on whatsapp')) return { kind: 'not-on-whatsapp', text };
  if (
    low.startsWith('failed to resolve identifier') ||
    (low.startsWith('identifier ') && low.endsWith('not found')) ||
    low.startsWith("you're not logged in") ||
    low.startsWith('unknown command') ||
    low.startsWith('usage:') ||
    low.startsWith('this bridge does not support')
  ) {
    return { kind: 'failed', text };
  }
  return undefined;
}

export const NEW_NUMBER_TEXT = {
  notOnWhatsApp: "That number isn't on WhatsApp.",
  noBotChat: "Couldn't find your chat with the WhatsApp bridge bot, so no chat could be started.",
  sendFailed: "Couldn't send the request to the WhatsApp bridge. Please try again.",
  timeout:
    "The WhatsApp bridge didn't answer in time. If the chat appears in your list later, it worked.",
};
