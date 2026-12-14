#!/usr/bin/env node
/**
 * "New number" (WhatsApp start-chat): number clean-up and reading the bridge bot's answer.
 * Bot texts below are real answers from @whatsappbot on chagai.website (numbers replaced).
 *
 *   npm run test:wa-new-number
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyBridgeReply,
  normalizeNumber,
  prettyNumber,
  roomIdFromLink,
  startChatCommand,
} from '../src/app/features/wa-new-number/waNewNumber.ts';

test('numbers: any spelling becomes +<country><number>', () => {
  for (const raw of ['+41 79 123 45 67', '0041 79 123 45 67', '079 123 45 67', '(079) 123-45-67',
    '79 123 45 67', '41791234567', ' +41 79.123.45.67 ']) {
    assert.deepEqual(normalizeNumber(raw), { e164: '+41791234567' }, raw);
  }
  assert.deepEqual(normalizeNumber('+49 151 2345 6789'), { e164: '+4915123456789' });
  assert.deepEqual(normalizeNumber('0049 151 23456789'), { e164: '+4915123456789' });
  assert.deepEqual(normalizeNumber('+1 (415) 555-0100'), { e164: '+14155550100' });
});

test('numbers: impossible ones are refused before anything is sent', () => {
  for (const raw of ['', '   ', 'abc', '12345', '+41 79 123 45 6', '+41 79 123 45 678', '+1234567890123456']) {
    assert.ok('error' in normalizeNumber(raw), raw);
  }
});

test('command + preview', () => {
  assert.equal(startChatCommand('+41791234567'), '!wa pm +41791234567');
  assert.equal(prettyNumber('+41791234567'), '+41 79 123 45 67');
  assert.equal(prettyNumber('+4915123456789'), '+4915123456789');
});

test('room id from matrix.to links (v12 ids without server, old ids, %-encoded, ?via)', () => {
  assert.equal(roomIdFromLink('(https://matrix.to/#/!mrF4v_9oBAcgYRIggMTFK1jiHcVqPDYdUJH-RRY-LT0)'),
    '!mrF4v_9oBAcgYRIggMTFK1jiHcVqPDYdUJH-RRY-LT0');
  assert.equal(roomIdFromLink('at [x](https://matrix.to/#/!EgpbSIkvygrOmJhhji:chagai.website)'),
    '!EgpbSIkvygrOmJhhji:chagai.website');
  assert.equal(roomIdFromLink('href="https://matrix.to/#/%21abc%3Achagai.website?via=chagai.website"'),
    '!abc:chagai.website');
  assert.equal(roomIdFromLink('https://matrix.to/#/@whatsapp_lid-1:chagai.website'), undefined);
  assert.equal(roomIdFromLink('no link'), undefined);
});

test('bot answers', () => {
  const created = classifyBridgeReply(
    'Created chat with `lid-123` / +41791234567 (WA): +41791234567 (WA) (https://matrix.to/#/!mrF4v_9oBAcgYRIggMTFK1jiHcVqPDYdUJH-RRY-LT0)',
    'Created chat with <code>lid-123</code> / <a href="https://matrix.to/#/@whatsapp_lid-123:chagai.website">x</a>: <a href="https://matrix.to/#/%21mrF4v_9oBAcgYRIggMTFK1jiHcVqPDYdUJH-RRY-LT0">x</a>'
  );
  assert.deepEqual(created, { kind: 'room', roomId: '!mrF4v_9oBAcgYRIggMTFK1jiHcVqPDYdUJH-RRY-LT0', created: true });
  const old = classifyBridgeReply(
    'You already have a direct chat with `41791234567` / Anna (WA) at [Anna (WA)](https://matrix.to/#/!EgpbSIkvygrOmJhhji:chagai.website)'
  );
  assert.deepEqual(old, { kind: 'room', roomId: '!EgpbSIkvygrOmJhhji:chagai.website', created: false });
  // link only in the formatted body
  assert.equal(classifyBridgeReply('Created chat with x: x', '<a href="https://matrix.to/#/%21r%3Ahs">x</a>').roomId, '!r:hs');

  const no = 'Failed to resolve identifier: the server said +41772860143 is not on WhatsApp';
  assert.deepEqual(classifyBridgeReply(no), { kind: 'not-on-whatsapp', text: no });
  for (const t of ['Failed to resolve identifier: the server did not respond to the query',
    'Identifier <code>+41</code> not found', "You're not logged in",
    'Unknown command, use the `help` command for help.', 'Usage: `!wa pm <identifier>`']) {
    assert.equal(classifyBridgeReply(t).kind, 'failed', t);
  }
  assert.equal(classifyBridgeReply('Created chat with x (no link)').kind, 'failed');
});

test('bot chatter that is not an answer is ignored', () => {
  for (const t of ['State update for +41766524456: `CONNECTED`',
    'State update for +41766524456: `TRANSIENT_DISCONNECT` (`wa-transient-disconnect`) not resolved, error',
    "Hello, I'm a WhatsApp bridge bot.", 'Successfully logged in as +41766524456', '']) {
    assert.equal(classifyBridgeReply(t), undefined, t);
  }
});
