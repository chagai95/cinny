// Hide room events unless a chat's "Show room events in this chat" switch is on.
//
// Pure rules, no React and no SDK, so the unit test (scripts/test-room-events.mjs) runs them as
// they are. The Android app (Matrix Chat) implements the same spec; the switch is shared:
//
//   room account data   website.chagai.timeline   { "show_events": true | false }   absent = false
//
// Switch off (the default), the timeline hides:
//   - room changes: joins / leaves / invites / kicks / bans, name / picture changes, chat name,
//     topic and picture changes;
//   - the WhatsApp bridge's pure system notices, recognised by the marker the bridge puts in the
//     content (com.beeper.action_message.type), never by their text:
//       message_history_notice  "X sent message history to Y (85 messages), starting …"
//       disappearing_timer      "Set the disappearing message timer to 1 day" / "Automatically …"
// It keeps real messages (and notices without that marker), undecryptable messages, calls (the
// bridge's "call" notices and Matrix call events), and replies to a hidden event.
// Switch on: every room event shows, also those the global "hide membership / nick-avatar
// changes" settings would hide (the switch overrides them for this chat).

export const ROOM_TIMELINE_TYPE = 'website.chagai.timeline';

export const BRIDGE_MARKER = 'com.beeper.action_message';
export const HIDDEN_BRIDGE_NOTICE_TYPES: readonly string[] = [
  'message_history_notice',
  'disappearing_timer',
];

/** The room-change state events this switch is about (Cinny renders these four). */
export const ROOM_CHANGE_TYPES: readonly string[] = [
  'm.room.member',
  'm.room.name',
  'm.room.topic',
  'm.room.avatar',
];

/** The per-chat switch. Anything but a literal `true` is off. */
export const readShowEvents = (content: unknown): boolean =>
  typeof content === 'object' &&
  content !== null &&
  (content as { show_events?: unknown }).show_events === true;

/** The content to write: keeps whatever else the other app stored under the same key. */
export const showEventsContent = (
  previous: unknown,
  show: boolean
): Record<string, unknown> => ({
  ...(typeof previous === 'object' && previous !== null && !Array.isArray(previous)
    ? (previous as Record<string, unknown>)
    : {}),
  show_events: show,
});

/** A bridge system notice of a hidden kind (m.notice + the bridge's marker). */
export const isHiddenBridgeNotice = (content: unknown): boolean => {
  if (typeof content !== 'object' || content === null) return false;
  const c = content as Record<string, unknown>;
  if (c.msgtype !== 'm.notice') return false;
  const marker = c[BRIDGE_MARKER];
  if (typeof marker !== 'object' || marker === null) return false;
  const { type } = marker as { type?: unknown };
  return typeof type === 'string' && HIDDEN_BRIDGE_NOTICE_TYPES.includes(type);
};

export type TimelineEventShape = {
  type: string;
  isState: boolean;
  content: unknown;
};

/** Should this event be left out of the chat's timeline? */
export const hideInTimeline = (event: TimelineEventShape, showEvents: boolean): boolean => {
  if (showEvents) return false;
  if (event.isState) return ROOM_CHANGE_TYPES.includes(event.type);
  if (event.type === 'm.room.message') return isHiddenBridgeNotice(event.content);
  return false;
};
