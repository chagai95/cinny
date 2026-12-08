#!/usr/bin/env node
/**
 * The inline "Translate" button under a message (shared spec with the Android app):
 *  - off by default, on per chat (room account data website.chagai.translate {inline});
 *  - with the switch on, only under a message that is FOR SURE in a language he does not read
 *    (global account data website.chagai.translate.settings {read_languages}, default en/de/he);
 *  - short / mixed / emoji-only / unsure text: no button;
 *  - a translation that is on screen stays; "Translate" in the message menu is always there;
 *  - the language is detected in the browser, lazily, once per message.
 *
 * Runs the real rule and the real detector (eld, extrasmall table) on realistic chat messages.
 *
 *   npm run test:inline-translate
 */
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_READ_LANGUAGES,
  ROOM_TRANSLATE_TYPE,
  TRANSLATE_SETTINGS_TYPE,
  judgeDetection,
  judgeText,
  prepareText,
  readInlineSwitch,
  readLanguages,
  showInlineTranslateRow,
  showTranslateMenuItem,
} from '../src/app/features/translation/inlineTranslateRule.ts';
import {
  clearDetectionCacheForTests,
  detectForEvent,
  loadDetector,
  peekDetection,
  setDetectorImportForTests,
} from '../src/app/features/translation/languageDetect.ts';
import {
  onTranslateRequest,
  requestEventTranslation,
} from '../src/app/features/translation/translateRequests.ts';
import { READ, FOREIGN, UNSURE, MIXED_READ } from './fixtures/inline-translate-messages.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const detect = await loadDetector();
const DEFAULT = [...DEFAULT_READ_LANGUAGES];
const verdict = (text, list = DEFAULT) => judgeText(text, list, detect);
/** The whole rule for one message, as the component applies it. */
const buttonShows = (text, { inlineOn, list = DEFAULT, translationActive = false }) =>
  showInlineTranslateRow({
    inlineOn,
    verdict: inlineOn ? verdict(text, list) : undefined,
    translationActive,
  });

// ---- the shared keys --------------------------------------------------------------------------

test('account-data keys are the ones shared with the Android app', () => {
  assert.equal(ROOM_TRANSLATE_TYPE, 'website.chagai.translate');
  assert.equal(TRANSLATE_SETTINGS_TYPE, 'website.chagai.translate.settings');
});

test('the per-chat switch is off unless the content says inline: true', () => {
  assert.equal(readInlineSwitch(undefined), false); // key absent
  assert.equal(readInlineSwitch({}), false);
  assert.equal(readInlineSwitch({ inline: false }), false);
  assert.equal(readInlineSwitch({ inline: 'true' }), false);
  assert.equal(readInlineSwitch({ inline: 1 }), false);
  assert.equal(readInlineSwitch(null), false);
  assert.equal(readInlineSwitch({ inline: true }), true);
  assert.equal(readInlineSwitch({ inline: true, other: 'kept by the other app' }), true);
});

test('"languages I read": default is exactly en, de, he when the key is absent', () => {
  assert.deepEqual(DEFAULT, ['en', 'de', 'he']);
  assert.deepEqual(readLanguages(undefined), ['en', 'de', 'he']);
  assert.deepEqual(readLanguages({}), ['en', 'de', 'he']);
  assert.deepEqual(readLanguages({ read_languages: 'en' }), ['en', 'de', 'he']);
  // a stored list is taken as it is — also an empty one, also one without English
  assert.deepEqual(readLanguages({ read_languages: ['en'] }), ['en']);
  assert.deepEqual(readLanguages({ read_languages: [] }), []);
  assert.deepEqual(readLanguages({ read_languages: ['fr', 'it'] }), ['fr', 'it']);
  // tidy: case, region, duplicates, junk
  assert.deepEqual(readLanguages({ read_languages: ['EN', 'de-CH', 'en', 7, '', 'x1'] }), [
    'en',
    'de',
  ]);
  // the default list is not handed out by reference
  readLanguages(undefined).push('xx');
  assert.deepEqual(readLanguages(undefined), ['en', 'de', 'he']);
});

// ---- the visibility rule ----------------------------------------------------------------------

test('switch off: no button, whatever the language', () => {
  ['foreign', 'read', 'unsure', undefined].forEach((v) =>
    assert.equal(
      showInlineTranslateRow({ inlineOn: false, verdict: v, translationActive: false }),
      false
    )
  );
  assert.equal(buttonShows(FOREIGN.fr[0], { inlineOn: false }), false);
  assert.equal(buttonShows(FOREIGN.ru[0], { inlineOn: false }), false);
});

test('switch on: only a for-sure foreign message gets the button', () => {
  const on = (v) =>
    showInlineTranslateRow({ inlineOn: true, verdict: v, translationActive: false });
  assert.equal(on('foreign'), true);
  assert.equal(on('read'), false);
  assert.equal(on('unsure'), false);
  assert.equal(on(undefined), false); // detection still running: show nothing
});

test('a translation that is on screen keeps its row, switch on or off', () => {
  [true, false].forEach((inlineOn) =>
    ['foreign', 'read', 'unsure', undefined].forEach((v) =>
      assert.equal(showInlineTranslateRow({ inlineOn, verdict: v, translationActive: true }), true)
    )
  );
  assert.equal(buttonShows(READ.en[0], { inlineOn: false, translationActive: true }), true);
});

test('"Translate" in the message menu: every text message, no switch, no language', () => {
  assert.equal(showTranslateMenuItem({ backendConfigured: true, hasText: true }), true);
  assert.equal(showTranslateMenuItem({ backendConfigured: true, hasText: false }), false); // a photo
  assert.equal(showTranslateMenuItem({ backendConfigured: false, hasText: true }), false);
  // the rule does not even take the switch or a language
  assert.equal(showTranslateMenuItem.length, 1);

  const menu = read('src/app/features/room/message/Message.tsx');
  const item = menu.indexOf('<MessageTranslateItem mEvent={mEvent} onClose={closeMenu} />');
  assert.ok(item > 0, 'Translate is not in the message menu');
  // sits in the menu's main group, before the group with Delete / Report
  assert.ok(menu.lastIndexOf('<Menu>', item) > 0);
  const itemSrc = read('src/app/features/translation/MessageTranslateItem.tsx');
  assert.match(itemSrc, /showTranslateMenuItem\(/);
  assert.ok(!/useRoomInlineTranslate|useLanguageVerdict|useReadLanguages/.test(itemSrc));
});

// ---- real messages through the real detector --------------------------------------------------

test('languages he reads never get the button (English, German, Swiss German, Hebrew)', () => {
  Object.entries(READ).forEach(([lang, messages]) =>
    messages.forEach((text) => {
      assert.notEqual(verdict(text), 'foreign', `${lang}: "${text}" was judged foreign`);
      assert.equal(buttonShows(text, { inlineOn: true }), false, `${lang}: "${text}"`);
    })
  );
});

test('English, German and Hebrew are recognised as such (not merely "unsure")', () => {
  const known = (list) => list.filter((text) => verdict(text) === 'read').length / list.length;
  assert.ok(known(READ.en) >= 0.9, `English recognised: ${known(READ.en)}`);
  assert.ok(known(READ.de) >= 0.9, `German recognised: ${known(READ.de)}`);
  assert.ok(known(READ.he) >= 0.9, `Hebrew recognised: ${known(READ.he)}`);
});

test('foreign messages get the button: French, Italian, Spanish, Arabic, Russian and more', () => {
  Object.entries(FOREIGN).forEach(([lang, messages]) => {
    const shown = messages.filter((text) => buttonShows(text, { inlineOn: true })).length;
    assert.ok(
      shown / messages.length >= 0.85,
      `${lang}: only ${shown} of ${messages.length} got the button`
    );
  });
  // and the detector names the right language
  const top = (text) => detect(prepareText(text).clean).language;
  Object.entries({ fr: 'fr', it: 'it', es: 'es', ar: 'ar', ru: 'ru' }).forEach(([key, code]) =>
    FOREIGN[key].forEach((text) => assert.equal(top(text), code, text))
  );
  READ.he.forEach((text) => assert.equal(top(text), 'he', text));
});

test('too short, emoji-only, links, mixed scripts: never a button', () => {
  UNSURE.forEach((text) => {
    assert.equal(verdict(text), 'unsure', `"${text}"`);
    assert.equal(buttonShows(text, { inlineOn: true }), false, `"${text}"`);
  });
  // also when he reads nothing at all
  UNSURE.forEach((text) => assert.equal(verdict(text, []), 'unsure', `"${text}"`));
});

test('mixed English / German: never a button', () => {
  MIXED_READ.forEach((text) => assert.equal(buttonShows(text, { inlineOn: true }), false, text));
});

test('the list decides: German is foreign for an English-only reader, French can be added', () => {
  assert.equal(verdict(READ.de[2], ['en']), 'foreign');
  assert.equal(verdict(READ.he[1], ['en']), 'foreign');
  assert.equal(verdict(READ.en[2], ['en']), 'read');
  assert.equal(verdict(FOREIGN.fr[1]), 'foreign');
  assert.equal(verdict(FOREIGN.fr[1], [...DEFAULT, 'fr']), 'read');
  assert.equal(verdict(FOREIGN.it[1], [...DEFAULT, 'fr']), 'foreign');
});

test('a read language that scores close to the winner makes it "unsure", not foreign', () => {
  const detection = { language: 'nl', reliable: true, scores: { nl: 0.72, de: 0.66, en: 0.3 } };
  assert.equal(judgeDetection(detection, ['en', 'de', 'he']), 'unsure');
  assert.equal(judgeDetection(detection, ['en']), 'foreign');
  // not reliable or a low score: unsure
  assert.equal(judgeDetection({ ...detection, reliable: false }, ['en']), 'unsure');
  assert.equal(
    judgeDetection({ language: 'nl', reliable: true, scores: { nl: 0.4 } }, ['en']),
    'unsure'
  );
  assert.equal(judgeDetection({ language: '', reliable: false, scores: {} }, ['en']), 'unsure');
  assert.equal(judgeDetection(undefined, ['en']), 'unsure');
});

test('links, addresses, code and emoji are not judged as language', () => {
  const p = prepareText(
    'Regarde ça https://example.com/the-best-english-page @marie:example.org 😂 `const x = 1`'
  );
  assert.equal(p.clean, 'Regarde ça');
  assert.equal(p.skip, 'too-short');
  assert.equal(prepareText('תודה רבה! thank you so much my friend').skip, 'mixed-scripts');
  assert.equal(prepareText('Merci beaucoup').skip, 'too-short');
  assert.equal(prepareText(FOREIGN.fr[0]).skip, undefined);
});

// ---- detection: lazy, cached per message, never blocking --------------------------------------

test('detection is cached per message and does not run twice', async () => {
  clearDetectionCacheForTests();
  let calls = 0;
  const real = await import('eld/extrasmall');
  setDetectorImportForTests(async () => ({
    eld: {
      detect: (text) => {
        calls += 1;
        return real.eld.detect(text);
      },
    },
  }));
  const text = FOREIGN.it[1];
  assert.equal(peekDetection('$a', text), undefined); // not known yet: nothing is shown
  const [first, second] = await Promise.all([
    detectForEvent('$a', text),
    detectForEvent('$a', text),
  ]);
  assert.equal(first.language, 'it');
  assert.equal(second, first);
  assert.equal(calls, 1);
  assert.equal(peekDetection('$a', text), first); // now answered at once
  await detectForEvent('$a', text);
  assert.equal(calls, 1);
  // an edited message is detected again
  assert.equal(peekDetection('$a', FOREIGN.es[1]), undefined);
  assert.equal((await detectForEvent('$a', FOREIGN.es[1])).language, 'es');
  assert.equal(calls, 2);
});

test('short text is answered without loading the detector; a failed load is retried', async () => {
  clearDetectionCacheForTests();
  let loads = 0;
  setDetectorImportForTests(async () => {
    loads += 1;
    throw new Error('offline');
  });
  assert.equal(peekDetection('$short', 'ok 👍').language, '');
  assert.equal((await detectForEvent('$short', 'ok 👍')).language, '');
  assert.equal(loads, 0);
  // offline: no answer, no crash, nothing cached
  assert.equal((await detectForEvent('$b', FOREIGN.fr[0])).language, '');
  assert.equal(loads, 1);
  assert.equal(peekDetection('$b', FOREIGN.fr[0]), undefined);
  // back online: it works
  const real = await import('eld/extrasmall');
  setDetectorImportForTests(async () => real);
  assert.equal((await detectForEvent('$b', FOREIGN.fr[0])).language, 'fr');
});

test('the detector is not in the start-up bundle: only a lazy import, in one place', () => {
  const walk = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) return walk(p);
      return /\.(ts|tsx|js|jsx)$/.test(e.name) && !e.name.endsWith('.d.ts') ? [p] : [];
    });
  const users = walk(path.join(ROOT, 'src')).filter((p) =>
    /['"]eld(\/[a-z]+)?['"]/.test(fs.readFileSync(p, 'utf8'))
  );
  assert.deepEqual(
    users.map((p) => path.relative(ROOT, p)),
    ['src/app/features/translation/languageDetect.ts']
  );
  const src = read('src/app/features/translation/languageDetect.ts');
  assert.match(src, /import\('eld\/extrasmall'\)/);
  assert.ok(!/^import .* from 'eld/m.test(src), 'eld must not be imported statically');
  // nothing is sent anywhere for detection
  assert.ok(!/fetch\(|XMLHttpRequest|authedRequest/.test(src));
});

// ---- wiring ------------------------------------------------------------------------------------

test('the message menu reaches the message: a request runs that message only', () => {
  const got = [];
  const offA = onTranslateRequest('$a', () => got.push('a'));
  const offB = onTranslateRequest('$b', () => got.push('b'));
  assert.equal(requestEventTranslation('$a'), 1);
  assert.deepEqual(got, ['a']);
  assert.equal(requestEventTranslation('$nobody'), 0);
  offA();
  assert.equal(requestEventTranslation('$a'), 0);
  offB();
  assert.deepEqual(got, ['a']);
});

test('the row under a message goes through the rule; the switch is in the chat settings', () => {
  const row = read('src/app/features/translation/MessageTranslation.tsx');
  assert.match(row, /showInlineTranslateRow\(\{/);
  assert.match(row, /if \(!showRow\) return null;/);
  assert.match(row, /useRoomInlineTranslate\(room\)/);
  const hook = read('src/app/features/translation/useTranslation.ts');
  assert.match(hook, /onTranslateRequest\(eventId/);
  const roomSettings = read('src/app/features/translation/RoomAutoTranslate.tsx');
  assert.match(roomSettings, /title="Show Translate button in this chat"/);
  const settings = read('src/app/features/settings/translation/Translation.tsx');
  assert.match(settings, /title="Languages I read"/);
  // both settings live in account data (shared with the Android app), not in local storage
  const store = read('src/app/features/translation/useInlineTranslate.ts');
  assert.match(store, /setRoomAccountData\(room\.roomId, ROOM_TRANSLATE_TYPE/);
  assert.match(store, /RoomEvent\.AccountData/);
  assert.match(store, /ClientEvent\.AccountData/);
  assert.ok(!/localStorage/.test(store));
});

test('the transcript of a voice / video message can be translated from its popover', () => {
  const popover = read('src/app/features/transcription/TranscribeButton.tsx');
  assert.match(popover, /<TranscriptTranslate text=\{result\.text\} \/>/);
  // the Transcribe button itself is unchanged
  assert.match(popover, /label = 'Transcribe voice message'/);
});
