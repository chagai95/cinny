#!/usr/bin/env node
/**
 * The unread list and the user's own read receipts.
 *
 * Regression test for: "a chat with new messages disappears from Unread when the
 * same catch-up /sync also carries an OLDER read receipt of mine" (e.g. a read on
 * the phone that a bridge mirrored while this tab was closed).
 *
 * Nothing is mocked on the SDK side: a real matrix-js-sdk client processes real
 * /sync response bodies through its own `SyncApi`, so the order in which the SDK
 * stores the counts and emits timeline events and receipts is the real one. The
 * app side is the real listener logic (`receiptUnreadUpdate`), the real batcher
 * (`createUnreadScheduler`) and the real `roomToUnreadAtom`.
 *
 *   npm run test:unread-receipt
 */
import test from 'node:test';
import assert from 'node:assert/strict';
// eslint-disable-next-line import/no-extraneous-dependencies
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createStore } from 'jotai';
import { enableMapSet } from 'immer';
import { createClient, RoomEvent, MemoryStore, NotificationCountType } from 'matrix-js-sdk';
import { SyncApi } from 'matrix-js-sdk/lib/sync.js';

// the app does this once at start-up (src/index.tsx)
enableMapSet();

const SRC = new URL('../src/', import.meta.url).pathname;
// Inside the repo, so the bundle resolves the same `jotai` / `matrix-js-sdk`
// instances this script imports.
const outDir = mkdtempSync(join(new URL('.', import.meta.url).pathname, '.tmp-unread-receipt-'));
process.on('exit', () => rmSync(outDir, { recursive: true, force: true }));

const outfile = join(outDir, 'roomToUnread.mjs');
await build({
  entryPoints: [`${SRC}app/state/room/roomToUnread.ts`],
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  packages: 'external',
  logLevel: 'silent',
  plugins: [
    {
      // deep SDK imports are written without the extension in the app sources
      name: 'sdk-lib-extension',
      setup(b) {
        b.onResolve({ filter: /^matrix-js-sdk\/lib\// }, (args) => ({
          path: args.path.endsWith('.js') ? args.path : `${args.path}.js`,
          external: true,
        }));
      },
    },
  ],
});
const { receiptUnreadUpdate, createUnreadScheduler, roomToUnreadAtom } = await import(
  pathToFileURL(outfile).href
);

const ME = '@me:hs';
const ANNA = '@whatsapp_4179:hs';
const ROOM = '!chat:hs';
const NOW = 1_800_000_000_000;

let seq = 0;
const msg = (id, sender = ANNA, extra = {}) => ({
  type: 'm.room.message',
  event_id: id,
  sender,
  // eslint-disable-next-line no-plusplus
  origin_server_ts: NOW + ++seq * 1000,
  content: { msgtype: 'm.text', body: id },
  ...extra,
});
const member = (userId, membership = 'join') => ({
  type: 'm.room.member',
  event_id: `$member-${userId}-${membership}`,
  sender: userId,
  state_key: userId,
  // eslint-disable-next-line no-plusplus
  origin_server_ts: NOW + ++seq * 1000,
  content: { membership },
});
const reaction = (id, target, sender = ANNA) => ({
  type: 'm.reaction',
  event_id: id,
  sender,
  // eslint-disable-next-line no-plusplus
  origin_server_ts: NOW + ++seq * 1000,
  content: { 'm.relates_to': { rel_type: 'm.annotation', event_id: target, key: '👍' } },
});
const receipt = (eventId, { type = 'm.read', userId = ME, threadId } = {}) => ({
  type: 'm.receipt',
  content: {
    [eventId]: {
      [type]: { [userId]: { ts: NOW, ...(threadId ? { thread_id: threadId } : {}) } },
    },
  },
});

/** One joined-room /sync body. */
const syncBody = ({ state = [], timeline = [], ephemeral = [], accountData = [], count }) => ({
  next_batch: `s${seq}`,
  rooms: {
    join: {
      [ROOM]: {
        state: { events: state },
        timeline: { events: timeline, limited: false, prev_batch: 'p' },
        ephemeral: { events: ephemeral },
        account_data: { events: accountData },
        ...(count === undefined
          ? {}
          : { unread_notifications: { notification_count: count, highlight_count: 0 } }),
      },
    },
  },
});

/**
 * A real client + the app's unread wiring, without React: the two listeners of
 * `useBindRoomToUnreadAtom` feeding the real scheduler and atom.
 */
const setup = async () => {
  const mx = createClient({
    baseUrl: 'http://hs.invalid',
    userId: ME,
    deviceId: 'TEST',
    accessToken: 'none',
    store: new MemoryStore(),
    fetchFn: () => Promise.reject(new Error('no network in this test')),
  });
  const syncApi = new SyncApi(mx, {}, {});
  const store = createStore();
  const scheduler = createUnreadScheduler(mx, (action) => store.set(roomToUnreadAtom, action));

  // the live-message listener of the app (rooms here are neither spaces nor muted)
  mx.on(RoomEvent.Timeline, (mEvent, room, toStart, removed, data) => {
    if (!room || !data.liveEvent) return;
    if (mEvent.getType() !== 'm.room.message') return;
    if (mEvent.getSender() === ME) return;
    scheduler.queue({
      type: 'PUT',
      unreadInfo: {
        roomId: room.roomId,
        total: room.getUnreadNotificationCount(NotificationCountType.Total),
        highlight: room.getUnreadNotificationCount(NotificationCountType.Highlight),
      },
    });
  });
  const seen = [];
  mx.on(RoomEvent.Receipt, (mEvent, room) => {
    const update = receiptUnreadUpdate(mx, room, mEvent);
    if (update) {
      seen.push(update.type);
      scheduler.queue(update);
    }
  });

  let batch = 0;
  const sync = async (body) => {
    seen.length = 0;
    const old = batch ? `s${batch}` : undefined;
    batch += 1;
    await syncApi.processSyncResponse(
      { oldSyncToken: old, nextSyncToken: `s${batch}`, catchingUp: false },
      { ...body, next_batch: `s${batch}` }
    );
    // let the batcher flush (it coalesces with a 0 ms timer)
    await new Promise((r) => {
      setTimeout(r, 5);
    });
    return [...seen];
  };
  const unread = () => store.get(roomToUnreadAtom).get(ROOM);
  return { mx, sync, unread, dispose: () => scheduler.dispose() };
};

/** A chat that was read up to `$m0` when the tab was closed. */
const readChat = async () => {
  const t = await setup();
  await t.sync(
    syncBody({
      state: [member(ME), member(ANNA)],
      timeline: [msg('$m0')],
      ephemeral: [receipt('$m0')],
      count: 0,
    })
  );
  assert.equal(t.unread(), undefined, 'starts read');
  return t;
};

test('new messages + an OLDER own receipt in the same sync → the chat stays unread', async () => {
  const t = await readChat();
  // one message arrives and is read on the phone …
  await t.sync(syncBody({ timeline: [msg('$m1')], count: 1 }));
  assert.equal(t.unread()?.total, 1);

  // … then the tab is away; the catch-up sync brings three more messages AND
  // the receipt for $m1 (the bridge mirrored the phone's read of the old one).
  const updates = await t.sync(
    syncBody({
      timeline: [msg('$m2'), msg('$m3'), msg('$m4')],
      ephemeral: [receipt('$m1')],
      count: 3,
    })
  );
  assert.deepEqual(updates, ['PUT'], 'the receipt is answered with the current counts');
  assert.deepEqual(t.unread(), { total: 3, highlight: 0, from: null });
  t.dispose();
});

test('same, when the chat was not in the unread list before', async () => {
  const t = await readChat();
  await t.sync(
    syncBody({ timeline: [msg('$m1'), msg('$m2')], ephemeral: [receipt('$m0')], count: 2 })
  );
  assert.equal(t.unread()?.total, 2);
  t.dispose();
});

test('same with a private receipt (m.read.private)', async () => {
  const t = await readChat();
  await t.sync(
    syncBody({
      timeline: [msg('$m1'), msg('$m2'), msg('$m3')],
      ephemeral: [receipt('$m1', { type: 'm.read.private' })],
      count: 2,
    })
  );
  assert.equal(t.unread()?.total, 2);
  t.dispose();
});

test('an older own receipt arriving alone does not clear an unread chat', async () => {
  const t = await readChat();
  await t.sync(syncBody({ timeline: [msg('$m1'), msg('$m2')], count: 2 }));
  assert.equal(t.unread()?.total, 2);
  await t.sync(syncBody({ ephemeral: [receipt('$m1')], count: 1 }));
  assert.equal(t.unread()?.total, 1, 'still unread, with the new count');
  t.dispose();
});

test('receipt on the latest event → the chat is cleared', async () => {
  const t = await readChat();
  await t.sync(syncBody({ timeline: [msg('$m1'), msg('$m2')], count: 2 }));
  assert.equal(t.unread()?.total, 2);

  const updates = await t.sync(syncBody({ ephemeral: [receipt('$m2')], count: 0 }));
  assert.deepEqual(updates, ['DELETE']);
  assert.equal(t.unread(), undefined);
  t.dispose();
});

test('new messages + a receipt on the newest of them in the same sync → cleared', async () => {
  const t = await readChat();
  await t.sync(
    syncBody({ timeline: [msg('$m1'), msg('$m2')], ephemeral: [receipt('$m2')], count: 0 })
  );
  assert.equal(t.unread(), undefined);
  t.dispose();
});

test('reading to the end clears at once, before the server lowers the count', async () => {
  const t = await readChat();
  await t.sync(syncBody({ timeline: [msg('$m1'), msg('$m2')], count: 2 }));
  // the receipt comes back in a sync that does not carry new counts yet
  const updates = await t.sync(syncBody({ ephemeral: [receipt('$m2')] }));
  assert.deepEqual(updates, ['DELETE']);
  assert.equal(t.unread(), undefined, 'cleared although the SDK still holds count 2');
  t.dispose();
});

test('the local echo of my own read receipt clears at once', async () => {
  const t = await readChat();
  await t.sync(syncBody({ timeline: [msg('$m1'), msg('$m2')], count: 2 }));
  const room = t.mx.getRoom(ROOM);
  // what `mx.sendReadReceipt` does locally before the request goes out
  room.addLocalEchoReceipt(ME, room.findEventById('$m2'), 'm.read');
  await new Promise((r) => {
    setTimeout(r, 5);
  });
  assert.equal(t.unread(), undefined);
  t.dispose();
});

test('receipt on the last message, followed only by a reaction → cleared', async () => {
  const t = await readChat();
  await t.sync(syncBody({ timeline: [msg('$m1'), reaction('$r1', '$m1')], count: 1 }));
  await t.sync(syncBody({ ephemeral: [receipt('$m1')], count: 0 }));
  assert.equal(t.unread(), undefined);
  t.dispose();
});

test('my own message as the newest event keeps clearing the chat (unchanged)', async () => {
  const t = await readChat();
  await t.sync(syncBody({ timeline: [msg('$m1')], count: 1 }));
  assert.equal(t.unread()?.total, 1);
  // a reply from the phone, bridged as me; the server count is still 1
  await t.sync(syncBody({ timeline: [msg('$mine', ME)], count: 1 }));
  assert.equal(t.unread(), undefined);
  t.dispose();
});

test("somebody else's receipt changes nothing", async () => {
  const t = await readChat();
  await t.sync(syncBody({ timeline: [msg('$m1')], count: 1 }));
  const updates = await t.sync(syncBody({ ephemeral: [receipt('$m1', { userId: ANNA })] }));
  assert.deepEqual(updates, []);
  assert.equal(t.unread()?.total, 1);
  t.dispose();
});

test('a chat I left is cleared by a receipt, never listed', async () => {
  const t = await readChat();
  await t.sync(syncBody({ timeline: [msg('$m1'), msg('$m2')], count: 2 }));
  const room = t.mx.getRoom(ROOM);
  room.updateMyMembership('leave');
  const update = receiptUnreadUpdate(t.mx, room, {
    getContent: () => receipt('$m1').content,
  });
  assert.deepEqual(update, { type: 'DELETE', roomId: ROOM });
  t.dispose();
});
