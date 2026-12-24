#!/usr/bin/env node
/**
 * Calling out on a chat's call link (shared spec with the Matrix Chat Android app, CALL-LINK.md):
 * which link, the exact events, and when a tab may open.
 *
 *   npm run test:link-call
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  displayCallLink,
  effectiveCallLink,
  inviteContent,
  newestLinkFromOthers,
  normalizeCallLink,
  replyToCall,
} from '../src/app/features/link-call/callLink.ts';
import { LinkCallController } from '../src/app/features/link-call/LinkCallController.ts';

const ME = '@me:hs';
const HER = '@molly:hs';
const LINK = 'https://meet.example.org/x';
const ROOM = '!r:hs';

test('only web links are ever used', () => {
  assert.equal(normalizeCallLink(' meet.Example.org/Molly '), 'https://meet.example.org/Molly');
  assert.equal(normalizeCallLink('HTTPS://A.b:8443?x=1'), 'https://a.b:8443?x=1');
  for (const bad of [
    '',
    'x',
    'javascript:alert(1)',
    'intent://a.b',
    'data:text/html,a.b',
    'https://u:p@a.b/',
    'https://a.b/ c',
    'https://.a',
    null,
    5,
    {},
  ])
    assert.equal(normalizeCallLink(bad), undefined, String(bad));
});

test('shown without the scheme and the meeting settings', () => {
  assert.equal(
    displayCallLink('https://meet.example.org/x/#config.prejoinPageEnabled=false'),
    'meet.example.org/x'
  );
});

test('his own link wins over the shared one, then the one her calls carry', () => {
  const [a, b, c] = ['https://a.b/1', 'https://a.b/2', 'https://a.b/3'];
  assert.equal(effectiveCallLink({ url: a }, { url: b }, c), a);
  assert.equal(effectiveCallLink({}, { url: b }, c), b);
  assert.equal(effectiveCallLink(undefined, {}, c), c);
  assert.equal(effectiveCallLink(undefined, undefined), undefined);
  const invite = (sender, url) => ({
    type: 'm.call.invite',
    sender,
    content: { 'website.chagai.call_link': { url } },
  });
  assert.equal(
    newestLinkFromOthers(
      [invite(ME, a), invite(HER, 'javascript:x'), invite(HER, b), invite(HER, c)],
      ME
    ),
    b
  );
});

test('the invite is what the Android app sends', () => {
  const sdp =
    'v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=call link\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nc=IN IP4 0.0.0.0\r\na=inactive\r\n';
  assert.deepEqual(inviteContent('c', 'p', LINK), {
    call_id: 'c',
    party_id: 'p',
    version: '1',
    lifetime: 60000,
    offer: { type: 'offer', sdp },
    'website.chagai.call_link': { url: LINK },
  });
});

const ev = (type, callId, sender = HER, extra = {}) => ({
  type: `m.call.${type}`,
  sender,
  content: { call_id: callId, party_id: 'HERS', version: '1', ...extra },
});

test('only the other side, only this call', () => {
  assert.equal(
    replyToCall([ev('answer', 'old'), ev('answer', 'c', ME), ev('invite', 'c')], 'c', ME),
    undefined
  );
  assert.equal(
    replyToCall(
      [{ type: 'm.call.answer' }, { type: 'm.call.answer', sender: HER, content: null }],
      'c',
      ME
    ),
    undefined
  );
  assert.deepEqual(replyToCall([ev('reject', 'c'), ev('answer', 'c')], 'c', ME), {
    kind: 'answered',
    partyId: 'HERS',
  });
  assert.deepEqual(replyToCall([ev('reject', 'c')], 'c', ME), { kind: 'declined' });
  assert.deepEqual(replyToCall([ev('hangup', 'c')], 'c', ME), { kind: 'hungup' });
});

const flush = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

const setup = (t, { popup = true, sendFails = () => false } = {}) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_700_000_000_000 });
  const h = { sent: [], opened: [], server: [], polls: 0, offline: false };
  h.ctl = new LinkCallController({
    me: ME,
    send: async (roomId, type, content, txnId) => {
      h.sent.push({ roomId, type, content, txnId });
      if (sendFails(type, h)) throw new Error('no');
    },
    fetchReplies: async () => {
      h.polls += 1;
      if (h.offline) throw new Error('offline');
      return h.server;
    },
    openTab: (url) => {
      h.opened.push(url);
      return popup;
    },
  });
  h.phase = () => h.ctl.getState().phase;
  h.types = () => h.sent.map((s) => s.type.replace('m.call.', ''));
  h.callId = () => h.sent[0].content.call_id;
  h.call = async () => {
    h.ctl.start({ roomId: ROOM, name: 'Molly', link: LINK });
    await flush();
  };
  h.tick = async (ms) => {
    for (let left = ms; left > 0; left -= 500) {
      t.mock.timers.tick(Math.min(500, left));
      await flush();
    }
  };
  return h;
};

test('answered: opens the link once and confirms the answer', async (t) => {
  const h = setup(t);
  await h.call();
  assert.equal(h.phase(), 'ringing');
  await h.tick(5000);
  h.server = [ev('answer', h.callId())];
  await h.tick(1500);
  h.ctl.onEvents(ROOM, h.server);
  await h.tick(90_000);
  assert.deepEqual(h.opened, [LINK]);
  assert.deepEqual(h.types(), ['invite', 'select_answer']);
  assert.equal(h.sent[1].content.selected_party_id, 'HERS');
  assert.equal(h.sent[1].content.party_id, h.sent[0].content.party_id);
  assert.deepEqual([h.phase(), h.ctl.getState().opened], ['answered', true]);
});

test('answered but the pop-up is blocked: says so', async (t) => {
  const h = setup(t, { popup: false });
  await h.call();
  h.ctl.onEvents(ROOM, [ev('answer', h.callId())]);
  assert.deepEqual(
    [h.phase(), h.ctl.getState().opened, h.ctl.getState().link],
    ['answered', false, LINK]
  );
});

test('old answers, his own phone, another chat: nothing opens', async (t) => {
  const h = setup(t);
  h.ctl.onEvents(ROOM, [ev('answer', 'x')]);
  await h.call();
  h.server = [ev('answer', 'older'), ev('answer', h.callId(), ME)];
  h.ctl.onEvents('!other:hs', [ev('answer', h.callId())]);
  await h.tick(10_000);
  assert.deepEqual([h.phase(), h.opened], ['ringing', []]);
});

test('declined / hung up: nothing opens, nothing sent back', async (t) => {
  for (const [type, phase] of [
    ['reject', 'declined'],
    ['hangup', 'ended'],
  ]) {
    await t.test(type, async (t2) => {
      const h = setup(t2);
      await h.call();
      h.server = [ev(type, h.callId())];
      await h.tick(1500);
      assert.deepEqual([h.phase(), h.opened, h.types()], [phase, [], ['invite']]);
    });
  }
});

test('cancel: hangup, and a later answer opens nothing', async (t) => {
  const h = setup(t);
  await h.call();
  h.ctl.cancel();
  await flush();
  h.ctl.onEvents(ROOM, [ev('answer', h.callId())]);
  h.server = [ev('answer', h.callId())];
  await h.tick(90_000);
  assert.deepEqual([h.phase(), h.opened, h.types()], ['idle', [], ['invite', 'hangup']]);
  assert.equal(h.sent[1].content.reason, 'user_hangup');
  assert.equal(h.sent[1].content.call_id, h.callId());
  assert.equal(h.sent[1].content.party_id, h.sent[0].content.party_id);
});

test('no answer in 60 s: hangup invite_timeout; an answer in the last second still counts', async (t) => {
  const h = setup(t);
  await h.call();
  await h.tick(59_500);
  assert.equal(h.phase(), 'ringing');
  await h.tick(1000);
  assert.equal(h.phase(), 'no-answer');
  assert.deepEqual([h.types(), h.sent[1].content.reason], [['invite', 'hangup'], 'invite_timeout']);

  await h.call();
  await h.tick(59_800);
  h.server = [ev('answer', h.sent[2].content.call_id)];
  await h.tick(500);
  assert.equal(h.phase(), 'answered');
});

test('one call at a time', async (t) => {
  const h = setup(t);
  await Promise.all([h.call(), h.call()]);
  await h.call();
  assert.deepEqual(h.types(), ['invite']);
});

test('server refuses the invite: failed, and a hangup in case it did arrive', async (t) => {
  const h = setup(t, { sendFails: (type) => type === 'm.call.invite' });
  await h.call();
  assert.deepEqual([h.phase(), h.types()], ['failed', ['invite', 'hangup']]);
  await h.call();
  assert.equal(h.types().filter((x) => x === 'invite').length, 2);
});

test('hangup is retried with the same id until it arrives', async (t) => {
  const h = setup(t, { sendFails: (type, x) => type === 'm.call.hangup' && x.sent.length < 4 });
  await h.call();
  h.ctl.cancel();
  await h.tick(20_000);
  assert.deepEqual(h.types(), ['invite', 'hangup', 'hangup', 'hangup']);
  assert.equal(new Set(h.sent.slice(1).map((s) => s.txnId)).size, 1);
});

test('offline polls do not end the call; a slept computer opens no tab by itself', async (t) => {
  const h = setup(t);
  await h.call();
  h.offline = true;
  await h.tick(9000);
  assert.equal(h.phase(), 'ringing');
  h.offline = false;
  h.server = [ev('answer', h.callId())];
  t.mock.timers.setTime(Date.now() + 3_600_000);
  await h.tick(1500);
  assert.deepEqual([h.phase(), h.ctl.getState().opened, h.opened], ['answered', false, []]);
});
