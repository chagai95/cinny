#!/usr/bin/env node
/**
 * Video messages carry the same Transcribe button as voice/audio messages.
 *
 * The wiring crosses one upstream file (MsgTypeRenderers.tsx: MVideo's header
 * action slot) and one fork file (RenderMessageContent.tsx), so an upstream
 * merge can silently drop it. Structural check, like test-transcribe-popover:
 *  - MVideo offers `renderHeaderAction` and renders it in the header row, next
 *    to the download button (never on top of the player);
 *  - the video branch of RenderMessageContent hands it a TranscribeButton with
 *    the same roomId / eventId / mxc / encInfo wiring the audio player uses,
 *    only when both ids are known;
 *  - the button keeps its voice-message name by default (the smokes find it by
 *    that name) and the video one has its own.
 *
 *   npm run test:video-transcribe
 */
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const between = (src, from, to) => {
  const start = src.indexOf(from);
  assert.ok(start >= 0, `"${from}" not found`);
  const end = src.indexOf(to, start + from.length);
  assert.ok(end > start, `"${to}" not found after "${from}"`);
  return src.slice(start, end);
};

test('MVideo renders the header action next to the download button', () => {
  const mVideo = between(
    read('src/app/components/message/MsgTypeRenderers.tsx'),
    'export function MVideo(',
    'type RenderAudioContentProps'
  );
  assert.match(mVideo, /renderHeaderAction,/);
  const header = between(mVideo, '<AttachmentHeader>', '</AttachmentHeader>');
  const action = header.indexOf('renderHeaderAction?.({ url: mxcUrl, encInfo: content.file })');
  assert.ok(action >= 0, 'header action is not rendered in the attachment header');
  assert.ok(action < header.indexOf('<FileDownloadButton'), 'action must come before download');
  // Not inside the player box.
  assert.ok(!between(mVideo, '<AttachmentBox', '</AttachmentBox>').includes('renderHeaderAction'));
});

test('video messages get a TranscribeButton wired like the audio one', () => {
  const src = read('src/app/components/RenderMessageContent.tsx');
  const video = between(
    src,
    'if (msgType === MsgType.Video) {',
    'if (msgType === MsgType.Audio) {'
  );
  assert.match(video, /renderHeaderAction=\{\s*roomId && eventId\s*\?/);
  const button = between(video, '<TranscribeButton', '/>');
  ['roomId={roomId}', 'eventId={eventId}', 'mxc={url}', 'encInfo={encInfo}'].forEach((prop) =>
    assert.ok(button.includes(prop), `video TranscribeButton lacks ${prop}`)
  );
  assert.ok(button.includes('label="Transcribe video"'));

  const audio = read('src/app/components/message/content/AudioContent.tsx');
  assert.match(
    audio,
    /<TranscribeButton roomId=\{roomId\} eventId=\{eventId\} mxc=\{url\} encInfo=\{encInfo\} \/>/
  );
});

test('the button keeps its voice-message name unless told otherwise', () => {
  const src = read('src/app/features/transcription/TranscribeButton.tsx');
  assert.match(src, /label = 'Transcribe voice message',/);
  assert.match(src, /aria-label=\{label\}/);
});
