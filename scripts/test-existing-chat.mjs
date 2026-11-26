#!/usr/bin/env node
/**
 * Unit tests for "Open chat" — finding the private chat that already exists
 * with a person (src/app/utils/existingChat.ts).
 *
 *   npm run test:existing-chat
 *
 * Rooms are shaped like the real portals on chagai.website (2026-11-26): since
 * the WhatsApp bridge moved to LID ids a private chat holds the contact's
 * `@whatsapp_lid-…` ghost, while m.direct still lists the room under the
 * retired `@whatsapp_<phone>` ghost.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  channelIdNamesGhost,
  findChatAmong,
  isBridgeGhost,
  isGhostOfBot,
  matchChatRoom,
  orderUnloadedCandidates,
  pickBestChat,
  readDirectContent,
  topicPhone,
  viewFromState,
  whatsappGhostPhone,
} from '../src/app/utils/existingChat.ts';

const ME = '@me:chagai.website';
const WA_BOT = '@whatsappbot:chagai.website';
const TG_BOT = '@telegrambot:chagai.website';
const OWN_WA = '@whatsapp_41766524456:chagai.website';
const ANNA_LID = '@whatsapp_lid-208031790944286:chagai.website';
const ANNA_PHONE = '@whatsapp_41798522089:chagai.website';
const OTHER_LID = '@whatsapp_lid-999000111222333:chagai.website';
const RACHEL_TG = '@telegram_658736473:chagai.website';
const BOB = '@bob:matrix.org';

const ANNA_DM = '!annaDm:chagai.website';
const GROUP = '!baernDuetsch:chagai.website';

const waBridge = (channelId, ...type) => ({
  bridgebot: WA_BOT,
  roomType: type.length ? type[0] : 'dm',
  receiver: '41766524456',
  channelId,
});

const view = (over = {}) => ({
  roomId: ANNA_DM,
  joined: true,
  bridge: waBridge('208031790944286@lid'),
  functionalMembers: [WA_BOT],
  memberIds: [ME, WA_BOT, ANNA_LID],
  memberCount: 3,
  topic: '\u{1F4DE} +41 79 852 20 89 · WhatsApp private chat',
  ts: 1000,
  ...over,
});

const groupView = (over = {}) =>
  view({
    roomId: GROUP,
    bridge: waBridge('120363019838887264@g.us', undefined),
    memberIds: [ME, WA_BOT, ANNA_LID, OTHER_LID],
    memberCount: 40,
    topic: undefined,
    ...over,
  });

const ctx = (userId, over = {}) => ({
  myUserId: ME,
  userId,
  directForUser: new Set(),
  allDirect: new Set(),
  ...over,
});

test('ghost ids belong to their own bridge bot only', () => {
  assert.equal(isGhostOfBot(ANNA_LID, WA_BOT), true);
  assert.equal(isGhostOfBot(ANNA_LID, TG_BOT), false);
  assert.equal(isGhostOfBot(ANNA_LID, '@whatsappbot:hock.one'), false);
  assert.equal(isGhostOfBot(BOB, WA_BOT), false);
  assert.equal(isGhostOfBot(ME, WA_BOT), false);
  assert.equal(isBridgeGhost(RACHEL_TG, [WA_BOT, TG_BOT]), true);
  assert.equal(isBridgeGhost(BOB, [WA_BOT, TG_BOT]), false);
  assert.equal(isBridgeGhost('@some_one:chagai.website', [WA_BOT, TG_BOT]), false);
});

test('the chat id names the ghost: LID, phone, Telegram, never across networks', () => {
  assert.equal(channelIdNamesGhost(ANNA_LID, '208031790944286@lid', WA_BOT), true);
  assert.equal(channelIdNamesGhost(ANNA_PHONE, '41798522089@s.whatsapp.net', WA_BOT), true);
  // a LID chat is not the phone ghost with the same digits, and the other way round
  assert.equal(
    channelIdNamesGhost('@whatsapp_208031790944286:chagai.website', '208031790944286@lid', WA_BOT),
    false
  );
  assert.equal(channelIdNamesGhost(ANNA_LID, '208031790944286@s.whatsapp.net', WA_BOT), false);
  assert.equal(channelIdNamesGhost(RACHEL_TG, 'user:658736473', TG_BOT), true);
  assert.equal(channelIdNamesGhost(RACHEL_TG, '658736473@s.whatsapp.net', WA_BOT), false);
  assert.equal(channelIdNamesGhost(ANNA_LID, undefined, WA_BOT), false);
  assert.equal(channelIdNamesGhost(OTHER_LID, '208031790944286@lid', WA_BOT), false);
});

test('phone helpers', () => {
  assert.equal(whatsappGhostPhone(ANNA_PHONE), '41798522089');
  assert.equal(whatsappGhostPhone(ANNA_LID), undefined);
  assert.equal(whatsappGhostPhone(RACHEL_TG), undefined);
  assert.equal(topicPhone('\u{1F4DE} +41 79 852 20 89 · WhatsApp private chat'), '41798522089');
  assert.equal(topicPhone('call me on +41 79 852 20 89'), undefined);
  assert.equal(topicPhone(undefined), undefined);
});

test('Anna tapped in a group (LID ghost) → her private chat, although m.direct does not know that id', () => {
  const real = readDirectContent({ [ANNA_PHONE]: [ANNA_DM] }, ANNA_LID);
  assert.equal(real.directForUser.size, 0);
  const found = findChatAmong([groupView(), view()], ctx(ANNA_LID, real));
  assert.deepEqual(found, { roomId: ANNA_DM, reason: 'member', ts: 1000 });
});

test('her ghost is not lazy-loaded in the private chat → the chat id still finds it', () => {
  const lazy = view({ memberIds: [ME, WA_BOT] });
  assert.equal(matchChatRoom(lazy, ctx(ANNA_LID)), 'channel');
});

test('the retired phone ghost (old message in a group) → the same chat, via m.direct or the number', () => {
  const direct = readDirectContent({ [ANNA_PHONE]: [ANNA_DM] }, ANNA_PHONE);
  assert.equal(matchChatRoom(view(), ctx(ANNA_PHONE, direct)), 'phone');
  assert.equal(matchChatRoom(view({ topic: undefined }), ctx(ANNA_PHONE, direct)), 'direct');
  assert.equal(matchChatRoom(view({ topic: undefined }), ctx(ANNA_PHONE)), undefined);
  // m.direct naming somebody from another network / a Matrix user for a WhatsApp chat is not believed
  [RACHEL_TG, BOB].forEach((id) =>
    assert.equal(
      matchChatRoom(view(), ctx(id, { directForUser: new Set([ANNA_DM]) })),
      undefined,
      id
    )
  );
});

test('a group is never the chat with somebody, even when the server says we share it', () => {
  const mutual = new Set([GROUP]);
  assert.equal(matchChatRoom(groupView(), ctx(ANNA_LID, { mutual })), undefined);
  assert.equal(
    matchChatRoom(groupView({ bridge: waBridge('1@g.us', 'group') }), ctx(ANNA_LID, { mutual })),
    undefined
  );
  assert.equal(findChatAmong([groupView()], ctx(ANNA_LID, { mutual })), undefined);
});

test("somebody else's private chat is never returned", () => {
  assert.equal(matchChatRoom(view(), ctx(OTHER_LID)), undefined);
  assert.equal(matchChatRoom(view(), ctx(RACHEL_TG)), undefined);
  assert.equal(matchChatRoom(view(), ctx(BOB)), undefined);
});

test('never me, the bridge bot, a functional member or my own puppet', () => {
  const withPuppet = view({
    memberIds: [ME, WA_BOT, OWN_WA, ANNA_LID],
    functionalMembers: [WA_BOT],
  });
  const mutual = new Set([ANNA_DM]);
  [ME, WA_BOT, OWN_WA].forEach((id) =>
    assert.equal(matchChatRoom(withPuppet, ctx(id, { mutual })), undefined, id)
  );
  assert.equal(matchChatRoom(withPuppet, ctx(ANNA_LID, { mutual })), 'member');
});

test('a room I am not joined to does not count', () => {
  assert.equal(matchChatRoom(view({ joined: false }), ctx(ANNA_LID)), undefined);
});

test('mutual rooms find a bridged chat whose chat id says nothing about the person (LinkedIn, Teams)', () => {
  const linkedin = view({
    roomId: '!li:chagai.website',
    bridge: {
      bridgebot: '@linkedinbot:chagai.website',
      roomType: 'dm',
      channelId: 'urn:li:msg_conversation:(abc,2-xyz==)',
    },
    functionalMembers: ['@linkedinbot:chagai.website'],
    memberIds: [ME],
    topic: undefined,
  });
  const who = '@linkedin_ACoAAA8m0Ag:chagai.website';
  assert.equal(matchChatRoom(linkedin, ctx(who)), undefined);
  assert.equal(
    matchChatRoom(linkedin, ctx(who, { mutual: new Set(['!li:chagai.website']) })),
    'member'
  );
});

test('Telegram private chat by member and by chat id', () => {
  const tg = view({
    roomId: '!tg:chagai.website',
    bridge: {
      bridgebot: TG_BOT,
      roomType: 'dm',
      receiver: '1000674953',
      channelId: 'user:658736473',
    },
    functionalMembers: [TG_BOT],
    memberIds: [ME, TG_BOT],
    topic: undefined,
  });
  assert.equal(matchChatRoom(tg, ctx(RACHEL_TG)), 'channel');
  assert.equal(matchChatRoom(tg, ctx('@telegram_1000674953:chagai.website')), undefined);
  assert.equal(matchChatRoom(tg, ctx(ANNA_LID)), undefined);
});

test('an old bridge that does not mark 1:1 chats: only m.direct is trusted', () => {
  const old = view({
    roomId: '!fb:chagai.website',
    bridge: { bridgebot: '@facebookbot:chagai.website', channelId: '100000026709215' },
    functionalMembers: [],
    memberIds: [ME, '@facebookbot:chagai.website', '@facebook_100000026709215:chagai.website'],
    topic: undefined,
  });
  const who = '@facebook_100000026709215:chagai.website';
  assert.equal(matchChatRoom(old, ctx(who)), undefined);
  assert.equal(
    matchChatRoom(old, ctx(who, { directForUser: new Set(['!fb:chagai.website']) })),
    'direct'
  );
});

test('a normal Matrix user: m.direct, or a plain two-person room', () => {
  const plain = view({
    roomId: '!bob:matrix.org',
    bridge: undefined,
    functionalMembers: [],
    memberIds: [ME, BOB],
    memberCount: 2,
    topic: undefined,
  });
  assert.equal(
    matchChatRoom(plain, ctx(BOB, { directForUser: new Set(['!bob:matrix.org']) })),
    'direct'
  );
  assert.equal(matchChatRoom(plain, ctx(BOB)), 'pair');
  const publicRoom = { ...plain, roomId: '!big:matrix.org', memberCount: 300 };
  assert.equal(matchChatRoom(publicRoom, ctx(BOB)), undefined);
  assert.equal(matchChatRoom(plain, ctx('@carol:matrix.org')), undefined);
});

test('several matching chats: the strongest reason wins, then the most recent', () => {
  assert.equal(pickBestChat([]), undefined);
  const best = pickBestChat([
    { roomId: '!old', reason: 'direct', ts: 9000 },
    { roomId: '!a', reason: 'member', ts: 10 },
    { roomId: '!b', reason: 'channel', ts: 20 },
    { roomId: '!pair', reason: 'pair', ts: 99999 },
  ]);
  assert.equal(best.roomId, '!b');
});

test('a chat the app has not loaded is judged from its raw state', () => {
  const member = (id, membership, extra = {}) => ({
    type: 'm.room.member',
    state_key: id,
    content: { membership, ...extra },
  });
  const state = [
    member(ME, 'join'),
    member(WA_BOT, 'join'),
    member(ANNA_LID, 'join'),
    member(ANNA_PHONE, 'leave', { reason: 'Migrating to LIDs' }),
    {
      type: 'io.element.functional_members',
      state_key: '',
      content: { service_members: [WA_BOT] },
    },
    {
      type: 'm.room.topic',
      state_key: '',
      content: { topic: '\u{1F4DE} +41 79 852 20 89 · WhatsApp private chat' },
    },
    {
      type: 'm.bridge',
      state_key: 'net.maunium.whatsapp://whatsapp/41798522089@s.whatsapp.net',
      content: { bridgebot: WA_BOT },
    },
    {
      type: 'm.bridge',
      state_key: 'chagai.website/whatsapp',
      content: {
        bridgebot: WA_BOT,
        'com.beeper.room_type': 'dm',
        channel: { id: '208031790944286@lid', 'fi.mau.receiver': '41766524456' },
      },
    },
  ];
  const v = viewFromState(ANNA_DM, ME, state, 77);
  assert.equal(v.joined, true);
  assert.equal(v.memberCount, 3);
  assert.deepEqual(v.memberIds, [ME, WA_BOT, ANNA_LID]);
  assert.equal(v.bridge.roomType, 'dm');
  assert.equal(v.bridge.channelId, '208031790944286@lid');
  assert.equal(matchChatRoom(v, ctx(ANNA_LID)), 'member');
  assert.equal(matchChatRoom(v, ctx(ANNA_PHONE)), 'phone');
  assert.equal(matchChatRoom(v, ctx(OTHER_LID)), undefined);
  // I left that room: not a chat to open
  const left = viewFromState(ANNA_DM, ME, [member(ME, 'leave'), ...state.slice(1)]);
  assert.equal(matchChatRoom(left, ctx(ANNA_LID)), undefined);
});

test('not-loaded candidates: m.direct ones first, then same name, then recent; capped', () => {
  const order = orderUnloadedCandidates(
    [
      { roomId: '!recentGroup', name: 'Bärn Dütsch', ts: 900 },
      { roomId: '!named', name: 'Anna (WA)', ts: 5 },
      { roomId: '!direct', name: '', ts: 1 },
      { roomId: '!oldGroup', name: 'x', ts: 2 },
    ],
    new Set(['!direct']),
    'Anna (WA)',
    3
  );
  assert.deepEqual(order, ['!direct', '!named', '!recentGroup']);
});

test('m.direct content is read defensively', () => {
  const d = readDirectContent({ [BOB]: ['!a', 5, '!b'], '@x:y': '!notalist', '@z:y': ['!c'] }, BOB);
  assert.deepEqual([...d.directForUser], ['!a', '!b']);
  assert.deepEqual([...d.allDirect].sort(), ['!a', '!b', '!c']);
  assert.equal(readDirectContent(undefined, BOB).allDirect.size, 0);
});
