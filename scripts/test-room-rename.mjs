#!/usr/bin/env node
/**
 * Pencil next to the chat name: rename, and in bridged chats where he lacks the rights first ask
 * the bridge (`set-pl`, bridgev2 admin command) to raise him. Power levels below are copied from
 * real rooms on chagai.website (2026-12-14).
 *
 *   npm run test:room-rename
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canSetName,
  findBridgeBot,
  hasBridgeBot,
  nameLevel,
  pickManagementRoom,
  setPlCommand,
  targetLevel,
} from '../src/app/features/room-rename/bridgeRename.ts';

const ME = '@me:chagai.website';
const WA = '@whatsappbot:chagai.website';
const FB = '@messengerbot:chagai.website';
const TEAMS = '@msteamsbot:chagai.website';

// old WhatsApp DM portal: only the bot has power, name needs state_default 50
const waOldDm = {
  users: { [WA]: 9001 },
  users_default: 0,
  events: { 'm.room.encryption': 100 },
  state_default: 50,
};
// new WhatsApp DM portal: bridge lowered m.room.name to 0
const waNewDm = {
  users: { [WA]: 9001 },
  users_default: 0,
  events: { 'm.room.name': 0 },
  state_default: 50,
};
// Messenger DM: bot at 100, ghost at 50
const fbDm = {
  users: { '@messenger_1:chagai.website': 50, [FB]: 100 },
  events: { 'm.room.name': 50, 'm.room.power_levels': 100 },
  state_default: 50,
};

test('he can rename when his level is enough', () => {
  assert.equal(canSetName(waNewDm, ME), true);
  assert.equal(canSetName(waOldDm, ME), false);
  assert.equal(canSetName({ users: { [ME]: 100 }, state_default: 50 }, ME), true);
  assert.equal(canSetName(waOldDm, ME, new Set([ME])), true, 'creator in room v12');
  assert.equal(nameLevel(undefined), 0, 'no power levels event = anyone');
});

test('finds the WhatsApp bot and asks for 100', () => {
  const bot = findBridgeBot([ME, WA, '@whatsapp_4177:chagai.website'], ME, waOldDm);
  assert.deepEqual(bot, { botId: WA, prefix: '!wa', botLevel: 9001 });
  assert.equal(targetLevel(bot.botLevel, nameLevel(waOldDm)), 100);
});

test('Meta bot at exactly 100: ask for 99 so the bridge can still manage him', () => {
  const bot = findBridgeBot([ME, FB], ME, fbDm);
  assert.equal(bot.prefix, '!fb');
  assert.equal(targetLevel(bot.botLevel, nameLevel(fbDm)), 99);
});

test('room v12: bot is the creator (no users entry) and still counts', () => {
  const pl = { users: {}, users_default: 0, state_default: 50 };
  const bot = findBridgeBot([ME, TEAMS], ME, pl, new Set([TEAMS]));
  assert.equal(bot.prefix, '!msteams');
  assert.equal(targetLevel(bot.botLevel, 50), 100);
});

test('no bot / foreign bot / powerless bot -> nothing to ask', () => {
  assert.equal(findBridgeBot([ME, '@anna:chagai.website'], ME, waOldDm), undefined);
  assert.equal(
    findBridgeBot([ME, '@whatsappbot:other.org'], ME, { users: { '@whatsappbot:other.org': 100 } }),
    undefined
  );
  assert.equal(findBridgeBot([ME, WA], ME, { users: {}, state_default: 50 }), undefined);
  assert.equal(hasBridgeBot([ME, WA], ME), true);
  assert.equal(hasBridgeBot([ME, '@whatsappbot:other.org'], ME), false);
});

test('command text: from the bot chat with doin, else in the chat itself', () => {
  assert.equal(
    setPlCommand('!wa', '!room:chagai.website', ME, 100, true),
    '!wa doin !room:chagai.website set-pl @me:chagai.website 100'
  );
  assert.equal(
    setPlCommand('!tg', '!room:chagai.website', ME, 100, false),
    '!tg set-pl @me:chagai.website 100'
  );
});

test('bot chat = m.direct room where exactly he and the bot are joined', () => {
  const joined = { '!a': [ME, WA, '@x:y'], '!b': [ME, WA], '!c': [ME] };
  assert.equal(
    pickManagementRoom(['!c', '!a', '!b'], WA, ME, (r) => joined[r]),
    '!b'
  );
  assert.equal(
    pickManagementRoom(undefined, WA, ME, (r) => joined[r]),
    undefined
  );
  assert.equal(
    pickManagementRoom(['!zzz'], WA, ME, () => undefined),
    undefined
  );
});
