import { MatrixClient, MatrixEvent, MsgType, Room, RoomEvent } from 'matrix-js-sdk';
import { pickManagementRoom } from '../room-rename/bridgeRename';
import {
  NEW_NUMBER_TEXT,
  WA_BOT_LOCALPART,
  classifyBridgeReply,
  startChatCommand,
} from './waNewNumber';

export type StartStep = 'asking' | 'opening';

/** Error whose message is shown to him as is. `bridgeText` = the bot's own words, if any. */
export class NewNumberError extends Error {
  bridgeText?: string;

  constructor(message: string, bridgeText?: string) {
    super(message);
    this.bridgeText = bridgeText;
  }
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const joinedIds = (room: Room): string[] => room.getJoinedMembers().map((m) => m.userId);

/** His chat with the WhatsApp bridge bot (m.direct entry where only he and the bot are joined). */
export function findWhatsAppBotChat(mx: MatrixClient): string | undefined {
  const me = mx.getSafeUserId();
  const botId = `@${WA_BOT_LOCALPART}:${me.slice(me.indexOf(':') + 1)}`;
  const direct = mx.getAccountData('m.direct' as never)?.getContent() as
    | Record<string, string[]>
    | undefined;
  return pickManagementRoom(direct?.[botId], botId, me, (rid) => {
    const r = mx.getRoom(rid);
    return r ? joinedIds(r) : undefined;
  });
}

/**
 * Send `!wa pm <number>` into his bot chat, wait for the bot's answer, make sure he is in the
 * chat (accepting the invite if needed) and return its room id. Throws NewNumberError.
 */
export async function startWhatsAppChat(
  mx: MatrixClient,
  e164: string,
  onStep?: (step: StartStep) => void,
  answerTimeoutMs = 45000,
  roomTimeoutMs = 15000
): Promise<string> {
  const botChat = findWhatsAppBotChat(mx);
  if (!botChat) throw new NewNumberError(NEW_NUMBER_TEXT.noBotChat);
  const me = mx.getSafeUserId();
  const botId = `@${WA_BOT_LOCALPART}:${me.slice(me.indexOf(':') + 1)}`;
  onStep?.('asking');

  // Listen before sending so a fast answer is not missed.
  let onTimeline: ((e: MatrixEvent, r?: Room) => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sentAt = Number.MAX_SAFE_INTEGER;
  const answer = new Promise<ReturnType<typeof classifyBridgeReply>>((resolve) => {
    onTimeline = (e, r) => {
      if (r?.roomId !== botChat || e.getSender() !== botId) return;
      if (e.getType() !== 'm.room.message' || e.getTs() < sentAt - 2000) return;
      const c = e.getContent();
      const reply = classifyBridgeReply(c.body ?? '', c.formatted_body);
      if (reply) resolve(reply);
    };
    mx.on(RoomEvent.Timeline, onTimeline);
    timer = setTimeout(() => resolve(undefined), answerTimeoutMs);
  });
  const stopListening = () => {
    if (onTimeline) mx.removeListener(RoomEvent.Timeline, onTimeline);
    if (timer) clearTimeout(timer);
  };

  let reply: Awaited<typeof answer>;
  try {
    sentAt = Date.now();
    await mx.sendMessage(botChat, { msgtype: MsgType.Text, body: startChatCommand(e164) } as never);
  } catch {
    stopListening();
    throw new NewNumberError(NEW_NUMBER_TEXT.sendFailed);
  }
  try {
    reply = await answer;
  } finally {
    stopListening();
  }

  if (!reply) throw new NewNumberError(NEW_NUMBER_TEXT.timeout);
  if (reply.kind === 'not-on-whatsapp') {
    throw new NewNumberError(NEW_NUMBER_TEXT.notOnWhatsApp, reply.text);
  }
  if (reply.kind === 'failed') throw new NewNumberError(reply.text, reply.text);

  // The bridge invites him (Synapse usually accepts by itself); wait until the room shows up.
  onStep?.('opening');
  const { roomId } = reply;
  const until = Date.now() + roomTimeoutMs;
  for (;;) {
    const membership = mx.getRoom(roomId)?.getMyMembership();
    if (membership === 'join') break;
    if (membership === 'invite' || membership === 'leave') {
      // invite: accept it. leave: he left this chat earlier; the bridge does not invite him
      // back, so try to rejoin (works when the room allows it, otherwise the room view says why).
      // eslint-disable-next-line no-await-in-loop
      await mx.joinRoom(roomId).catch(() => undefined);
      break;
    }
    if (Date.now() > until) break; // open it anyway; the room view offers "Join"
    // eslint-disable-next-line no-await-in-loop
    await sleep(400);
  }
  return roomId;
}
