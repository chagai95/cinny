#!/usr/bin/env node
/**
 * Unit tests for Connect Bern group moderation (src/app/features/cb-moderation/).
 *
 *   npm run test:cb-moderation
 *
 * Covers: alert parsing (and the "only in the real alert room" rule), CB-group detection,
 * the 5 s Undo (undo cancels, expiry calls once, double click calls once), result rendering,
 * member history wording, hiding the controls on 403 (the cached store with a mocked fetch).
 * No network, no Matrix: fetch and timers are fakes.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALERT_ROOM_NAME,
  CBMOD_ALERT_KEY,
  accessFromStatus,
  createUndoTimer,
  describeAdded,
  describeAdmin,
  describeHistory,
  groupTimeline,
  groupTimelineRows,
  howKnown,
  memberSummary,
  formatScore,
  groupSet,
  isCbGroup,
  isTrustedAlert,
  parseAlert,
  parseAlertRoomId,
  parseGroups,
  parseMember,
  parseRemoveResult,
  readSpamAlerts,
  showCbControls,
  summarizeRemoveResult,
  toMs,
} from '../src/app/features/cb-moderation/cbmodCore.ts';
import { createRemoveQueue } from '../src/app/features/cb-moderation/removeQueue.ts';

const G1 = '!cbMain:chagai.website';
const G2 = '!cbJobs:chagai.website';
const SPAMMER = '@whatsapp_lid-111222333:chagai.website';

const alertContent = (extra = {}) => ({
  msgtype: 'm.notice',
  body: '🚨 Possible spam in Connect Bern Main from Crypto Guy',
  [CBMOD_ALERT_KEY]: {
    room_id: G1,
    event_id: '$spam1',
    sender: SPAMMER,
    sender_name: 'Crypto Guy',
    group_name: 'Connect Bern Main',
    score: 0.93,
    reason: 'crypto investment link',
    ...extra,
  },
});

/** Fake clock: setTimeout/clearTimeout driven by tick(ms). */
const fakeTimers = () => {
  let now = 0;
  let seq = 0;
  const pending = new Map();
  return {
    timers: {
      setTimeout: (fn, ms) => {
        seq += 1;
        pending.set(seq, { at: now + ms, fn });
        return seq;
      },
      clearTimeout: (h) => pending.delete(h),
    },
    tick: (ms) => {
      now += ms;
      [...pending.entries()]
        .filter(([, t]) => t.at <= now)
        .sort((a, b) => a[1].at - b[1].at)
        .forEach(([h, t]) => {
          pending.delete(h);
          t.fn();
        });
    },
    now: () => now,
    count: () => pending.size,
  };
};

const flush = () => new Promise((r) => setImmediate(r));

// ---- alert parsing ---------------------------------------------------------------------------

test('alert: full alert is parsed', () => {
  const a = parseAlert(alertContent());
  assert.deepEqual(a, {
    roomId: G1,
    eventId: '$spam1',
    sender: SPAMMER,
    senderName: 'Crypto Guy',
    groupName: 'Connect Bern Main',
    score: 0.93,
    reason: 'crypto investment link',
    excerpt: undefined,
    level: undefined,
    deleted: false,
  });
});

test('alert: exact contract example (§ 4)', () => {
  const a = parseAlert({
    msgtype: 'm.text',
    body: 'Possible spam in Connect Bern - main group from Spam Example (WA) (+41 79 000 00 00): https://t.me/+example …',
    'website.chagai.cbmod.alert': {
      room_id: '!AAAAexamplemain:chagai.website',
      event_id: '$examplespamevent',
      sender: '@whatsapp_lid-111111111111111:chagai.website',
      sender_name: 'Spam Example (WA)',
      group_name: 'Connect Bern - main group',
      score: 0.97,
      reason: 'telegram_invite_link',
      level: 'spam',
      deleted: false,
    },
  });
  assert.equal(a.groupName, 'Connect Bern - main group');
  assert.equal(a.senderName, 'Spam Example (WA)');
  assert.equal(formatScore(a.score), '97 %');
  assert.equal(a.level, 'spam');
  assert.equal(a.deleted, false);
  assert.equal(a.excerpt, undefined, 'excerpt comes from the original message / body');
});

test('alert: msgtype form with top-level fields, excerpt, string score', () => {
  const a = parseAlert({
    msgtype: CBMOD_ALERT_KEY,
    body: 'x',
    room_id: G1,
    event_id: '$e',
    sender: SPAMMER,
    score: '7',
    excerpt: 'Earn 5000 CHF a day',
  });
  assert.equal(a.score, 7);
  assert.equal(a.excerpt, 'Earn 5000 CHF a day');
  assert.equal(a.senderName, SPAMMER, 'falls back to the id');
  assert.equal(a.groupName, G1);
});

test('alert: incomplete / foreign content is not an alert', () => {
  assert.equal(parseAlert({ msgtype: 'm.text', body: 'hello' }), undefined);
  assert.equal(parseAlert(null), undefined);
  assert.equal(parseAlert('x'), undefined);
  assert.equal(parseAlert(alertContent({ sender: 'not-a-user' })), undefined);
  assert.equal(parseAlert(alertContent({ room_id: undefined })), undefined);
  assert.equal(parseAlert(alertContent({ event_id: 'nope' })), undefined);
  assert.equal(parseAlert({ [CBMOD_ALERT_KEY]: [1, 2] }), undefined);
});

test('alert: score formatting', () => {
  assert.equal(formatScore(0.93), '93 %');
  assert.equal(formatScore(1), '100 %');
  assert.equal(formatScore(7.25), '7.3');
  assert.equal(formatScore(undefined), undefined);
});

test('alert: card only in the real alert room, flagged message in a CB group', () => {
  const alert = parseAlert(alertContent());
  const groups = groupSet([{ roomId: G1, name: 'Main' }]);
  const base = { alert, inRoomId: '!alerts:x', inRoomName: ALERT_ROOM_NAME, inRoomJoined: 2 };
  assert.equal(isTrustedAlert({ ...base, groups }), true, 'by name, small room');
  assert.equal(isTrustedAlert({ ...base, inRoomName: 'Connect Bern Main', groups }), false);
  assert.equal(
    isTrustedAlert({ ...base, inRoomJoined: 40, groups }),
    false,
    'a big group with that name'
  );
  assert.equal(isTrustedAlert({ ...base, alertRoomId: '!alerts:x', groups }), true, 'by id');
  assert.equal(
    isTrustedAlert({ ...base, alertRoomId: '!other:x', groups }),
    false,
    'server named another room'
  );
  assert.equal(
    isTrustedAlert({ ...base, groups: groupSet([{ roomId: G2, name: 'Jobs' }]) }),
    false,
    'flagged room is not a CB group'
  );
  assert.equal(isTrustedAlert({ ...base, groups: undefined }), true, 'groups not loaded yet');
});

// ---- groups / CB-group detection ---------------------------------------------------------------

test('groups: {groups:[…]}, bare array, room-id strings; junk dropped', () => {
  assert.deepEqual(parseGroups({ groups: [{ room_id: G1, name: 'Main' }, { room_id: 'x' }, 5] }), [
    { roomId: G1, name: 'Main' },
  ]);
  assert.deepEqual(parseGroups([{ room_id: G2 }]), [{ roomId: G2, name: G2 }]);
  assert.deepEqual(parseGroups([G1]), [{ roomId: G1, name: G1 }]);
  assert.deepEqual(parseGroups(null), []);
  assert.equal(parseAlertRoomId({ groups: [], alert_room_id: '!a:x' }), '!a:x');
  assert.equal(parseAlertRoomId({ groups: [] }), undefined);
});

test('groups: exact contract example (§ 1)', () => {
  const data = {
    groups: [
      {
        room_id: '!AAAAexamplemain:chagai.website',
        name: 'Connect Bern - main group',
        network: 'whatsapp',
        networks: ['whatsapp', 'telegram'],
        spam_filter: true,
        bridged: true,
      },
      {
        room_id: '!BBBBexampleold:chagai.website',
        name: 'Connect Bern (old copy)',
        network: 'whatsapp',
        networks: [],
        spam_filter: true,
        bridged: false,
      },
    ],
    alert_room_id: '!CCCCexamplealerts:chagai.website',
  };
  assert.deepEqual(
    parseGroups(data).map((g) => g.name),
    ['Connect Bern - main group', 'Connect Bern (old copy)']
  );
  assert.equal(parseAlertRoomId(data), '!CCCCexamplealerts:chagai.website');
});

test('groups: isCbGroup', () => {
  const set = groupSet(parseGroups({ groups: [{ room_id: G1 }, { room_id: G2 }] }));
  assert.equal(isCbGroup(G1, set), true);
  assert.equal(isCbGroup('!dm:chagai.website', set), false);
  assert.equal(isCbGroup(G1, undefined), false, 'not loaded = no');
  assert.equal(isCbGroup(undefined, set), false);
});

// ---- hiding on 403 ----------------------------------------------------------------------------

test('access: 403/401 hide, 200 shows, 5xx/network = not shown (error)', () => {
  assert.equal(accessFromStatus(200), 'allowed');
  assert.equal(accessFromStatus(403), 'forbidden');
  assert.equal(accessFromStatus(401), 'forbidden');
  assert.equal(accessFromStatus(502), 'error');
  assert.equal(accessFromStatus(0), 'error');
  assert.equal(showCbControls('allowed'), true);
  ['forbidden', 'error', 'unknown'].forEach((a) => assert.equal(showCbControls(a), false));
});

test('access: store with mocked server — 403 → forbidden + cached; 200 → allowed', async () => {
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
  };
  const calls = [];
  let answer = { status: 403, body: { errcode: 'M_FORBIDDEN' } };
  globalThis.fetch = async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization });
    return {
      ok: answer.status >= 200 && answer.status < 300,
      status: answer.status,
      json: async () => answer.body,
    };
  };
  const { getCbmodStore } = await import('../src/app/features/cb-moderation/useCbmod.ts');
  const mkMx = (user) => ({ getUserId: () => user, getAccessToken: () => `tok-${user}` });

  const other = mkMx('@stayinginbern:chagai.website');
  const s1 = getCbmodStore(other);
  await flush();
  await flush();
  assert.equal(s1.get().access, 'forbidden');
  assert.equal(calls[0].url, 'https://mx.chagai.website/cbmod/groups');
  assert.equal(calls[0].auth, 'Bearer tok-@stayinginbern:chagai.website');
  assert.match(storage.get('cbmod.groups.v1.@stayinginbern:chagai.website'), /forbidden/);

  answer = {
    status: 200,
    body: { groups: [{ room_id: G1, name: 'Main' }], alert_room_id: '!al:x' },
  };
  const me = mkMx('@me:chagai.website');
  const s2 = getCbmodStore(me);
  assert.equal(s2.get().access, 'unknown', 'nothing shown before the answer');
  await flush();
  await flush();
  assert.equal(s2.get().access, 'allowed');
  assert.equal(s2.get().groupIds.has(G1), true);
  assert.equal(s2.get().alertRoomId, '!al:x');

  // server down later: the last good answer stays
  answer = { status: 502, body: undefined };
  s2.refresh();
  await flush();
  await flush();
  assert.equal(s2.get().access, 'allowed');
  delete globalThis.fetch;
});

// ---- Undo -----------------------------------------------------------------------------------

test('undo timer: expiry calls once; undo cancels; double start is one call', () => {
  const ft = fakeTimers();
  let n = 0;
  const t = createUndoTimer(() => (n += 1), 5000, ft.timers);
  assert.equal(t.start(), true);
  assert.equal(t.start(), false, 'second click ignored');
  ft.tick(4999);
  assert.equal(n, 0);
  ft.tick(1);
  assert.equal(n, 1);
  ft.tick(10000);
  assert.equal(n, 1);
  assert.equal(t.undo(), false, 'too late to undo');

  let m = 0;
  const u = createUndoTimer(() => (m += 1), 5000, ft.timers);
  u.start();
  ft.tick(3000);
  assert.equal(u.undo(), true);
  ft.tick(10000);
  assert.equal(m, 0);
  assert.equal(u.state(), 'undone');
  assert.equal(u.start(), false, 'cannot restart an undone timer');
});

test('remove queue: nothing is sent during the 5 s; undo sends nothing', async () => {
  const ft = fakeTimers();
  const sent = [];
  const q = createRemoveQueue(
    async (t) => {
      sent.push(t);
      return parseRemoveResult({ redacted: true, results: [{ room_id: G1, status: 'removed' }] });
    },
    { timers: ft.timers, now: ft.now }
  );
  const id = q.request({ userId: SPAMMER, name: 'Crypto Guy', eventId: '$spam1', roomId: G1 });
  assert.equal(q.items()[0].phase, 'pending');
  ft.tick(4000);
  assert.equal(sent.length, 0);
  assert.equal(q.undo(id), true);
  ft.tick(5000);
  await flush();
  assert.equal(sent.length, 0);
  assert.equal(q.items()[0].phase, 'undone');
});

test('remove queue: expiry sends exactly once; double click / second button sends once', async () => {
  const ft = fakeTimers();
  const sent = [];
  const q = createRemoveQueue(
    async (t) => {
      sent.push(t);
      return parseRemoveResult({
        redacted: true,
        results: [
          { room_id: G1, group_name: 'Main', status: 'removed' },
          { room_id: G2, group_name: 'Jobs', status: 'not_member' },
        ],
      });
    },
    { timers: ft.timers, now: ft.now }
  );
  const target = { userId: SPAMMER, name: 'Crypto Guy', eventId: '$spam1', roomId: G1 };
  assert.ok(q.request(target));
  assert.equal(q.request(target), undefined, 'double click');
  assert.equal(q.request({ ...target, eventId: null }), undefined, 'member-panel button meanwhile');
  ft.tick(5000);
  assert.equal(q.items()[0].phase, 'sending');
  assert.equal(q.request(target), undefined, 'click while sending');
  await flush();
  ft.tick(20000);
  await flush();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], {
    userId: SPAMMER,
    name: 'Crypto Guy',
    eventId: '$spam1',
    roomId: G1,
    force: undefined,
  });
  const done = q.items()[0];
  assert.equal(done.phase, 'done');
  assert.equal(done.result.redacted, true);
  // after it finished, a new attempt is possible again (e.g. "Remove anyway")
  assert.ok(q.request({ ...target, force: true }));
  assert.equal(q.items().length, 1, 'replaces the finished entry');
});

test('remove queue: server error is shown, not thrown', async () => {
  const ft = fakeTimers();
  const q = createRemoveQueue(
    async () => {
      throw new Error('HTTP 502');
    },
    { timers: ft.timers, now: ft.now }
  );
  q.request({ userId: SPAMMER, name: 'X' });
  ft.tick(5000);
  await flush();
  assert.equal(q.items()[0].phase, 'error');
  assert.equal(q.items()[0].error, 'HTTP 502');
});

// ---- result rendering ---------------------------------------------------------------------------

test('result: exact contract example (§ 3)', () => {
  const r = parseRemoveResult({
    user_id: '@whatsapp_lid-111111111111111:chagai.website',
    results: [
      {
        room_id: '!AAAAexamplemain:chagai.website',
        name: 'Connect Bern - main group',
        removed: true,
        status: 'removed',
        error: null,
        acted_as: '@me:chagai.website',
        network_status: 'ok',
      },
      {
        room_id: '!EEEEexamplehousing:chagai.website',
        name: 'Connect Bern – Housing',
        removed: false,
        status: 'not_member',
        error: null,
        acted_as: null,
        network_status: 'n/a',
      },
      {
        room_id: '!FFFFexamplegirls:chagai.website',
        name: 'Connect Bern Girls Hangouts',
        removed: false,
        status: 'failed',
        error: 'not admin in this group',
        acted_as: null,
        network_status: 'n/a',
      },
    ],
    redacted: true,
    redaction_error: null,
    audit_id: 17,
    dry_run: false,
  });
  const s = summarizeRemoveResult('Spam Example (WA)', r);
  assert.equal(s.tone, 'partial');
  assert.equal(s.title, 'Spam Example (WA) removed from 1 group (1 failed)');
  assert.deepEqual(s.lines, [
    'The message was deleted.',
    'Connect Bern - main group: removed',
    'Connect Bern – Housing: was not in it',
    'Connect Bern Girls Hangouts: failed: not admin in this group',
  ]);
});

test('result: removed:false wins; WhatsApp refused text kept; redaction error shown', () => {
  const r = parseRemoveResult({
    results: [
      {
        room_id: '!a:x',
        name: 'Main',
        removed: false,
        status: 'failed',
        error: 'WhatsApp refused: not admin (removed in Matrix only)',
      },
    ],
    redacted: false,
    redaction_error: 'M_FORBIDDEN',
  });
  const s = summarizeRemoveResult('X', r);
  assert.equal(s.tone, 'failure');
  assert.deepEqual(s.lines, [
    'The message could NOT be deleted (M_FORBIDDEN).',
    'Main: failed: WhatsApp refused: not admin (removed in Matrix only)',
  ]);
});

test('result: 409 protected body → refused, force offered only when allowed', () => {
  const admin = parseRemoveResult({
    error: 'protected',
    reason: 'has admin rights in Matrix (Staying in Bern - big group)',
    force_allowed: true,
  });
  assert.equal(admin.refused, 'has admin rights in Matrix (Staying in Bern - big group)');
  assert.equal(admin.forceAllowed, true);
  assert.deepEqual(summarizeRemoveResult('Anna', admin).lines, [
    'Not removed: has admin rights in Matrix (Staying in Bern - big group).',
    'You can remove them anyway.',
  ]);
  const own = parseRemoveResult({
    error: 'protected',
    reason: 'his own account',
    force_allowed: false,
  });
  assert.equal(own.forceAllowed, false);
  assert.deepEqual(summarizeRemoveResult('Me', own).lines, ['Not removed: his own account.']);
});

test('result: all removed + deleted', () => {
  const r = parseRemoveResult({
    ok: true,
    redacted: true,
    results: [
      { room_id: G1, group_name: 'Main', status: 'removed' },
      { room_id: G2, group_name: 'Jobs', ok: true },
    ],
  });
  const s = summarizeRemoveResult('Crypto Guy', r);
  assert.equal(s.tone, 'success');
  assert.equal(s.title, 'Crypto Guy removed from 2 groups');
  assert.deepEqual(s.lines, ['The message was deleted.', 'Main: removed', 'Jobs: removed']);
});

test('result: partial failure, not a member, message not deleted', () => {
  const r = parseRemoveResult({
    redacted: false,
    groups: [
      { room_id: G1, name: 'Main', status: 'removed' },
      { room_id: G2, name: 'Jobs', status: 'error', error: 'no power' },
      { room_id: '!c:x', name: 'Rides', status: 'not_member' },
    ],
  });
  assert.equal(r.ok, false);
  const s = summarizeRemoveResult('Crypto Guy', r);
  assert.equal(s.tone, 'partial');
  assert.equal(s.title, 'Crypto Guy removed from 1 group (1 failed)');
  assert.deepEqual(s.lines, [
    'The message could NOT be deleted.',
    'Main: removed',
    'Jobs: failed: no power',
    'Rides: was not in it',
  ]);
});

test('result: refused (admin / own account) and nothing to do', () => {
  const refused = summarizeRemoveResult('Anna', parseRemoveResult({ refused: 'Anna is an admin' }));
  assert.equal(refused.tone, 'failure');
  assert.equal(refused.title, 'Anna was not removed');
  assert.deepEqual(refused.lines, ['Not removed: Anna is an admin.']);
  const none = summarizeRemoveResult(
    'Bob',
    parseRemoveResult({ redacted: null, results: [{ room_id: G1, status: 'not_member' }] })
  );
  assert.equal(none.tone, 'success');
  assert.equal(none.title, 'Bob was not in any Connect Bern group');
  const failed = summarizeRemoveResult(
    'Bob',
    parseRemoveResult({ results: [{ room_id: G1, name: 'Main', ok: false }] })
  );
  assert.equal(failed.tone, 'failure');
  assert.equal(failed.title, 'Bob could not be removed');
});

// ---- member history wording ------------------------------------------------------------------------

test('member: exact contract example (§ 2)', () => {
  const info = parseMember('@x:y', {
    user_id: '@whatsapp_lid-111111111111111:chagai.website',
    display_name: 'Spam Example (WA)',
    network: 'whatsapp',
    network_id: '+41790000000',
    protected: false,
    protected_reason: null,
    groups: [
      {
        room_id: '!AAAAexamplemain:chagai.website',
        name: 'Connect Bern - main group',
        membership: 'join',
        joined_at: 1765000000000,
        added_by: null,
        added_how: 'bridge-sync',
        admin: false,
        power_level: 0,
        admin_since: null,
        made_admin_by: null,
      },
      {
        room_id: '!DDDDexamplesib:chagai.website',
        name: 'Staying in Bern - big group',
        membership: 'join',
        joined_at: 1750000000000,
        added_by: {
          user_id: '@whatsapp_lid-222222222222222:chagai.website',
          display_name: 'Admin Example (WA)',
        },
        added_how: 'invite',
        admin: true,
        power_level: 50,
        admin_since: 1751000000000,
        made_admin_by: { user_id: '@me:chagai.website', display_name: 'Chagai' },
      },
    ],
    history: [
      {
        ts: 1750000000000,
        room_id: '!DDDDexamplesib:chagai.website',
        group_name: 'Staying in Bern - big group',
        kind: 'added',
        by: {
          user_id: '@whatsapp_lid-222222222222222:chagai.website',
          display_name: 'Admin Example (WA)',
        },
        via: 'whatsapp',
        detail: null,
      },
      {
        ts: 1751000000000,
        room_id: '!DDDDexamplesib:chagai.website',
        group_name: 'Staying in Bern - big group',
        kind: 'made_admin',
        by: { user_id: '@me:chagai.website', display_name: 'Chagai' },
        via: 'whatsapp',
        detail: 'power level 0 -> 50',
      },
    ],
  });
  const nameOf = (id) => id;
  const date = (ms) => new Date(ms).toISOString().slice(0, 10);
  assert.equal(info.networkId, '+41790000000');
  assert.equal(info.protected, false);
  const [main, sib] = info.groups;
  assert.equal(main.groupName, 'Connect Bern - main group');
  assert.equal(
    describeAdded(main, nameOf, date),
    'Synced from WhatsApp/Telegram — who added them is unknown · 2025-12-06'
  );
  assert.equal(describeAdmin(main, nameOf, date), undefined);
  assert.equal(describeAdded(sib, nameOf, date), 'Added by Admin Example (WA) · 2025-06-15');
  assert.equal(describeAdmin(sib, nameOf, date), 'Made admin by Chagai · 2025-06-27');
  assert.equal(info.history.length, 2);
  assert.equal(
    describeHistory(info.history[1], nameOf, date),
    '2025-06-27 · Staying in Bern - big group — made admin by Chagai (power level 0 -> 50)'
  );
  assert.equal(describeHistory({ kind: 'removed' }, nameOf, date), 'removed');
});

test('member: added by / made admin by, unknown said honestly', () => {
  const info = parseMember(SPAMMER, {
    user_id: SPAMMER,
    groups: [
      {
        room_id: G1,
        group_name: 'Main',
        joined_at: '2026-12-03T10:00:00Z',
        added_by: '@whatsapp_lid-1:chagai.website',
        added_how: 'invite',
        admin: true,
        admin_since: 1765000000,
        made_admin_by: null,
      },
      {
        room_id: G2,
        group_name: 'Jobs',
        joined_at: null,
        added_by: null,
        added_how: 'unknown',
        admin: false,
      },
      { room_id: '!c:x', added_how: 'link', joined_at: 1765000000000 },
    ],
  });
  const nameOf = (id) => (id === '@whatsapp_lid-1:chagai.website' ? 'Anna' : id);
  const date = (ms) => new Date(ms).toISOString().slice(0, 10);
  const [g1, g2, g3] = info.groups;
  assert.equal(describeAdded(g1, nameOf, date), 'Added by Anna · 2026-12-03');
  assert.equal(describeAdmin(g1, nameOf, date), 'Made admin by unknown · 2025-12-06');
  assert.equal(describeAdded(g2, nameOf, date), 'How they got in: unknown');
  assert.equal(describeAdmin(g2, nameOf, date), undefined);
  assert.equal(
    describeAdded(g3, nameOf, date),
    'How they got in: unknown · 2025-12-06',
    'link-joins cannot be told apart'
  );
  assert.equal(g2.groupName, 'Jobs');
});

test('member: timestamps in s, ms, ISO; junk → undefined', () => {
  assert.equal(toMs(1765000000), 1765000000000);
  assert.equal(toMs(1765000000000), 1765000000000);
  assert.equal(toMs('2026-12-03T10:00:00Z'), Date.parse('2026-12-03T10:00:00Z'));
  assert.equal(toMs('garbage'), undefined);
  assert.equal(toMs(null), undefined);
  assert.equal(toMs(0), undefined);
});

test('setting: spam_alerts — missing / unreadable = ON (contract § 4), off only when false', () => {
  assert.equal(readSpamAlerts({ spam_alerts: true }), true);
  assert.equal(readSpamAlerts({ spam_alerts: false }), false);
  assert.equal(readSpamAlerts({ spam_alerts: false, suspect_alerts: true }), false);
  assert.equal(readSpamAlerts(undefined), true);
  assert.equal(readSpamAlerts({}), true);
  assert.equal(readSpamAlerts('junk'), true);
});

test('member: per-group timeline — removed, came back, admin, unknown adder', () => {
  const G = '!g:x';
  const H = [
    { ts: Date.UTC(2025, 0, 5), roomId: G, kind: 'joined', via: 'bridge-sync' },
    {
      ts: Date.UTC(2025, 2, 1),
      roomId: G,
      kind: 'removed',
      by: '@a:x',
      byName: 'Anna',
      detail: 'spam',
    },
    { ts: Date.UTC(2025, 5, 9), roomId: G, kind: 'added', by: '@b:x', byName: 'Ben' },
    { ts: Date.UTC(2025, 6, 1), roomId: G, kind: 'made_admin', detail: 'power level 0 -> 50' },
    { ts: Date.UTC(2025, 7, 1), roomId: G, kind: 'left' },
    { ts: Date.UTC(2025, 8, 1), roomId: G, kind: 'joined', via: 'matrix' },
    { ts: Date.UTC(2025, 1, 1), roomId: '!other:x', kind: 'added' },
    { roomId: G, kind: 'admin_removed' },
  ];
  const date = (ms) => new Date(ms).toISOString().slice(0, 10);
  assert.deepEqual(
    groupTimeline(H, G, (id) => id, date),
    [
      '2025-01-05 — joined via WhatsApp/Telegram sync (who added them is unknown)',
      '2025-03-01 — removed by Anna (spam)',
      '2025-06-09 — came back — added by Ben',
      '2025-07-01 — made admin by unknown',
      '2025-08-01 — left by themselves',
      '2025-09-01 — came back — joined by themselves',
      'date unknown — admin rights taken away by unknown',
    ]
  );
  assert.deepEqual(
    groupTimeline(H, '!none:x', (id) => id, date),
    []
  );
});

test('member v1.1: added_at date when the adder is unknown, join guess, past groups, returning', () => {
  const info = parseMember('@x:y', {
    user_id: '@x:y',
    groups: [
      {
        room_id: '!a:x',
        name: 'Girls Hangouts',
        joined_at: null,
        added_at: Date.UTC(2024, 8, 8),
        added_how: 'bridge-sync',
        added_by: null,
        join_method_guess: 'self-join-likely',
        came_back: true,
        times_removed: 1,
        admin: false,
      },
      {
        room_id: '!b:x',
        name: 'Main',
        joined_at: null,
        added_at: Date.UTC(2024, 1, 2),
        added_how: 'bridge-sync',
        admin: false,
      },
    ],
    past_groups: [
      { room_id: '!c:x', name: 'Housing', membership: 'leave', added_how: 'invite', admin: false },
    ],
    history: [
      {
        ts: Date.UTC(2024, 8, 9),
        room_id: '!a:x',
        kind: 'joined',
        via: 'whatsapp',
        returning: true,
      },
    ],
  });
  const date = (ms) => new Date(ms).toISOString().slice(0, 10);
  const [a, b] = info.groups;
  assert.equal(
    describeAdded(a, (i) => i, date),
    'Probably joined by themselves via the invite link (WhatsApp does not confirm) · 2024-09-08'
  );
  assert.equal(a.cameBack, true);
  assert.equal(a.timesRemoved, 1);
  assert.equal(
    describeAdded(b, (i) => i, date),
    'Synced from WhatsApp/Telegram — who added them is unknown · 2024-02-02'
  );
  assert.deepEqual(
    info.pastGroups.map((g) => g.groupName),
    ['Housing']
  );
  assert.deepEqual(
    groupTimeline(info.history, '!a:x', (i) => i, date),
    ['2024-09-09 — came back — joined by themselves']
  );
});

test('member summary + how-we-know + removal source (his phone vs this tool)', () => {
  const ME = '@me:chagai.website';
  const G = '!g:x';
  const MAIN = '!main:x';
  const info = parseMember('@h:x', {
    groups: [
      {
        room_id: G,
        name: 'Girls',
        added_at: Date.UTC(2025, 5, 1),
        added_how: 'bridge-sync',
        added_by: null,
        admin: true,
        admin_since: Date.UTC(2025, 6, 1),
        made_admin_by: { user_id: ME, display_name: 'Chagai' },
        came_back: true,
        previous_memberships: [
          {
            started_at: Date.UTC(2024, 0, 1),
            ended_at: Date.UTC(2024, 2, 1),
            ended_how: 'removed',
            ended_by: { user_id: ME, display_name: 'Chagai' },
          },
        ],
      },
      {
        room_id: MAIN,
        name: 'Main',
        added_at: Date.UTC(2025, 1, 1),
        added_how: 'unknown',
        admin: false,
      },
    ],
    past_groups: [],
    history: [
      {
        ts: Date.UTC(2024, 0, 1),
        room_id: G,
        group_name: 'Girls',
        kind: 'added',
        by: { user_id: '@w:x', display_name: 'Wendy' },
        via: 'whatsapp',
      },
      {
        ts: Date.UTC(2024, 2, 1),
        room_id: G,
        group_name: 'Girls',
        kind: 'removed',
        by: { user_id: ME, display_name: 'Chagai' },
        via: 'whatsapp',
      },
      {
        ts: Date.UTC(2025, 5, 1),
        room_id: G,
        group_name: 'Girls',
        kind: 'joined',
        by: null,
        via: 'bridge-sync',
        returning: true,
      },
      {
        ts: Date.UTC(2025, 8, 1),
        room_id: MAIN,
        group_name: 'Main',
        kind: 'removed',
        by: { user_id: ME },
        via: 'matrix',
      },
      {
        ts: Date.UTC(2025, 9, 1),
        room_id: MAIN,
        group_name: 'Main',
        kind: 'left',
        via: 'whatsapp',
      },
    ],
  });
  const date = (ms) => new Date(ms).toISOString().slice(0, 10);
  const nameOf = (id) => (id === ME ? 'you' : id);
  const mine = new Set([ME]);
  const nets = new Map([
    [G, ['whatsapp']],
    [MAIN, ['whatsapp', 'telegram']],
  ]);
  assert.deepEqual(memberSummary({ info, roomId: G, groupNetworks: nets, nameOf, date, mine }), [
    'First joined 2024-01-01 (Girls)',
    'Current membership since 2025-06-01, adder unknown (synced by the bridge) — came back after an earlier membership',
    'Removed before: yes — 2024-03-01, Girls, by you on your phone (WhatsApp); 2025-09-01, Main, by you here (this tool / a Matrix app)',
    'Left by themselves: 2025-10-01 (Main)',
    'Admin: made admin by Chagai on 2025-07-01',
  ]);
  const main = memberSummary({ info, roomId: MAIN, groupNetworks: nets, nameOf, date, mine });
  assert.equal(main[1], 'Current membership since 2025-02-01, adder unknown (never recorded)');
  assert.equal(
    main[4],
    'Admin: not visible in this group (its WhatsApp admins are not shown here)'
  );
  const rows = groupTimelineRows(info.history, G, nameOf, date, mine);
  assert.deepEqual(
    rows.map((r) => r.how),
    ['WhatsApp told us who', 'WhatsApp told us who', 'synced by the bridge, adder unknown']
  );
  assert.equal(rows[1].text, '2024-03-01 — removed by you on your phone (WhatsApp)');
  assert.equal(
    rows[2].text,
    '2025-06-01 — came back — joined via WhatsApp/Telegram sync (who added them is unknown)'
  );
  assert.equal(howKnown({ kind: 'left', via: 'whatsapp' }), 'WhatsApp did not say who');
  assert.equal(howKnown({ kind: 'added' }), 'not recorded');
  const s2 = memberSummary({
    info: { ...info, history: [] },
    roomId: G,
    groupNetworks: nets,
    nameOf,
    date,
    mine,
  });
  assert.equal(s2[2], 'Removed before: yes — 2024-03-01, Girls, by Chagai');
  assert.equal(s2[3], 'Left by themselves: never');
  const nobody = memberSummary({
    info: parseMember('@n:x', {}),
    roomId: G,
    groupNetworks: nets,
    nameOf,
    date,
  });
  assert.deepEqual(nobody, [
    'First joined: unknown',
    'Not in this group right now',
    'Removed before: no',
    'Left by themselves: never',
    'Admin: never',
  ]);
});

test('timeline: a ghost accepting the add is not "joined by themselves"', () => {
  const date = (ms) => new Date(ms).toISOString().slice(0, 10);
  const rows = groupTimelineRows(
    [
      { ts: Date.UTC(2025, 6, 5), roomId: '!g:x', kind: 'added', via: 'bridge-sync' },
      {
        ts: Date.UTC(2025, 6, 5, 0, 1),
        roomId: '!g:x',
        kind: 'joined',
        via: 'matrix',
        detail: 'accepted invite',
      },
    ],
    '!g:x',
    (i) => i,
    date
  );
  assert.deepEqual(rows, [
    {
      ts: Date.UTC(2025, 6, 5),
      text: '2025-07-05 — added (by unknown)',
      how: 'synced by the bridge, adder unknown',
    },
    {
      ts: Date.UTC(2025, 6, 5, 0, 1),
      text: '2025-07-05 — joined (accepted the add)',
      how: 'recorded in Matrix',
    },
  ]);
});
