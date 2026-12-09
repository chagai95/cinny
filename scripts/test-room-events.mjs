#!/usr/bin/env node
/**
 * "Show room events in this chat" (shared spec with the Android app):
 *  - off by default (room account data website.chagai.timeline {show_events}, absent = off);
 *  - off: room changes (member / name / topic / avatar) and the WhatsApp bridge's
 *    "sent message history" + disappearing-timer notices are hidden, by the bridge's marker only;
 *  - real messages, the bridge's call notices, notices without the marker, undecryptable
 *    messages and replies stay; on: everything shows.
 * Event contents are copied from real events of his server (mautrix-whatsapp v0.2610.0).
 *
 *   npm run test:room-events
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ROOM_TIMELINE_TYPE,
  BRIDGE_MARKER,
  hideInTimeline,
  isHiddenBridgeNotice,
  readShowEvents,
  showEventsContent,
} from '../src/app/features/room-events/roomEventsRule.ts';

const historyNotice = {
  body: 'Anastasia (WA) sent message history to Annalaura Zinno (WA) (85 messages), starting Nov 9, 2026 at 3:25 AM.',
  'com.beeper.action_message': { type: 'message_history_notice' },
  'com.beeper.disappearing_timer': {},
  'm.mentions': {},
  msgtype: 'm.notice',
};
const ownHistoryNotice = {
  body: '@chagaifriedlander (WA) sent message history to Ben (WA) (100 messages), starting Nov 5, 2026 at 7:56 PM.',
  'com.beeper.action_message': { type: 'message_history_notice' },
  'fi.mau.double_puppet_source': 'mautrix-whatsapp',
  msgtype: 'm.notice',
};
const timerNotice = {
  body: 'Automatically enabled disappearing message timer (90 days) because incoming message is disappearing',
  'com.beeper.action_message': { implicit: true, timer: 7776000000, timer_type: 'after_send', type: 'disappearing_timer' },
  msgtype: 'm.notice',
};
const callNotice = { body: 'Incoming call', 'com.beeper.action_message': { type: 'call' }, msgtype: 'm.notice' };
const voiceCall = { body: 'Missed voice call', 'com.beeper.action_message': { type: 'call', call_type: 'voice' }, msgtype: 'm.notice' };
const errorNotice = { body: '⚠️ Your message was not bridged: not admin', msgtype: 'm.notice', 'm.relates_to': { 'm.in_reply_to': { event_id: '$x' } } };
const personSameWords = { body: historyNotice.body, msgtype: 'm.text' };
const replyToHidden = { body: 'what is this?', msgtype: 'm.text', 'm.relates_to': { 'm.in_reply_to': { event_id: '$hidden' } } };

const msg = (content) => ({ type: 'm.room.message', isState: false, content });
const state = (type, content = {}) => ({ type, isState: true, content });

test('key and marker are the ones agreed with the Android app', () => {
  assert.equal(ROOM_TIMELINE_TYPE, 'website.chagai.timeline');
  assert.equal(BRIDGE_MARKER, 'com.beeper.action_message');
});

test('the switch: only a literal true shows events', () => {
  for (const c of [undefined, null, {}, [], 'true', { show_events: 'true' }, { show_events: 1 }, { show_events: false }])
    assert.equal(readShowEvents(c), false, JSON.stringify(c));
  assert.equal(readShowEvents({ show_events: true }), true);
  assert.equal(readShowEvents({ other: 1, show_events: true }), true);
});

test('writing keeps the other fields', () => {
  assert.deepEqual(showEventsContent({ other: 'x', show_events: false }, true), { other: 'x', show_events: true });
  assert.deepEqual(showEventsContent(undefined, false), { show_events: false });
  assert.deepEqual(showEventsContent(['x'], true), { show_events: true });
});

test('detector: hidden bridge kinds', () => {
  assert.equal(isHiddenBridgeNotice(historyNotice), true);
  assert.equal(isHiddenBridgeNotice(ownHistoryNotice), true);
  assert.equal(isHiddenBridgeNotice(timerNotice), true);
});

test('detector: never by text, calls and other notices stay', () => {
  assert.equal(isHiddenBridgeNotice(personSameWords), false);
  assert.equal(isHiddenBridgeNotice({ body: 'I sent message history to Ben', msgtype: 'm.notice' }), false);
  assert.equal(isHiddenBridgeNotice({ body: 'Set the disappearing message timer to 1 day', msgtype: 'm.text' }), false);
  assert.equal(isHiddenBridgeNotice({ ...historyNotice, msgtype: 'm.text' }), false);
  assert.equal(isHiddenBridgeNotice(callNotice), false);
  assert.equal(isHiddenBridgeNotice(voiceCall), false);
  assert.equal(isHiddenBridgeNotice(errorNotice), false);
  assert.equal(isHiddenBridgeNotice({ msgtype: 'm.notice', [BRIDGE_MARKER]: 'message_history_notice' }), false);
  assert.equal(isHiddenBridgeNotice({ msgtype: 'm.notice', [BRIDGE_MARKER]: { type: 1 } }), false);
  assert.equal(isHiddenBridgeNotice(null), false);
  assert.equal(isHiddenBridgeNotice('x'), false);
});

test('switch off: room changes and bridge system notices hidden, the rest stays', () => {
  const hidden = [
    state('m.room.member', { membership: 'join' }),
    state('m.room.member', { membership: 'leave' }),
    state('m.room.member', { membership: 'invite' }),
    state('m.room.member', { membership: 'ban' }),
    state('m.room.member', { membership: 'join', displayname: 'New name' }),
    state('m.room.name'),
    state('m.room.topic'),
    state('m.room.avatar'),
    msg(historyNotice),
    msg(ownHistoryNotice),
    msg(timerNotice),
  ];
  for (const e of hidden) assert.equal(hideInTimeline(e, false), true, JSON.stringify(e));
  const kept = [
    msg({ body: 'hello', msgtype: 'm.text' }),
    msg(personSameWords),
    msg(replyToHidden),
    msg(callNotice),
    msg(voiceCall),
    msg(errorNotice),
    { type: 'm.room.encrypted', isState: false, content: { algorithm: 'm.megolm.v1.aes-sha2' } },
    { type: 'm.call.invite', isState: false, content: {} },
    state('org.matrix.msc3401.call.member', { application: 'm.call' }),
    state('m.room.create', { room_version: '12' }),
    { type: 'm.sticker', isState: false, content: {} },
  ];
  for (const e of kept) assert.equal(hideInTimeline(e, false), false, JSON.stringify(e));
});

test('switch on: nothing is hidden', () => {
  for (const e of [state('m.room.member'), state('m.room.name'), msg(historyNotice), msg(timerNotice)])
    assert.equal(hideInTimeline(e, true), false);
});
