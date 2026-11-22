#!/usr/bin/env node
/**
 * Unit tests for where the 🎤 transcript popover is placed
 * (src/app/features/transcription/placePopover.ts).
 *
 *   npm run test:transcribe-placement
 *
 * Regression for "the first time I open a transcript it is cut off, the second
 * time it fits": folds' PopOut measured the popover once, in its small loading
 * state. placePopover is re-run on every content size change and must always
 * keep the whole box on screen, for any content size and button position.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  placePopover,
  POPOVER_OFFSET,
  VIEWPORT_MARGIN,
} from '../src/app/features/transcription/placePopover.ts';

const setScreen = (w, h) => {
  globalThis.document = { documentElement: { clientWidth: w, clientHeight: h } };
  globalThis.window = { visualViewport: { height: h } };
};

const button = (left, top, size = 32) => ({
  getBoundingClientRect: () => ({ left, top, right: left + size, bottom: top + size }),
});

/** Popover of a given natural size; returns the box it ends up in. */
const place = (btn, contentW, contentH) => {
  const menu = { style: {}, offsetHeight: 2, clientHeight: 0, offsetWidth: contentW };
  const content = { offsetHeight: contentH };
  placePopover(btn, menu, content);
  const top = parseFloat(menu.style.top);
  const left = parseFloat(menu.style.left);
  const maxH = parseFloat(menu.style.maxHeight);
  const h = Math.min(contentH + 2, maxH);
  return { top, left, bottom: top + h, right: left + contentW, h, maxH };
};

const onScreen = (box, w, h) =>
  box.top >= VIEWPORT_MARGIN - 0.5 &&
  box.left >= VIEWPORT_MARGIN - 0.5 &&
  box.right <= w - VIEWPORT_MARGIN + 0.5 &&
  box.bottom <= h - VIEWPORT_MARGIN + 0.5;

test('phone: the reported case (button mid-screen, 322px wide transcript) stays on screen', () => {
  setScreen(390, 844);
  // mic button at x≈250, voice note near the top of the chat
  const box = place(button(234, 135), 322, 414);
  assert.ok(onScreen(box, 390, 844), JSON.stringify(box));
  assert.equal(box.left, VIEWPORT_MARGIN, 'shifted right instead of hanging off the left edge');
  assert.equal(box.top, 135 + 32 + POPOVER_OFFSET, 'no room above -> opens below the button');
});

test('opens above the button when it fits there (unchanged normal case)', () => {
  setScreen(1280, 800);
  const box = place(button(655, 600), 322, 300);
  assert.equal(box.bottom, 600 - POPOVER_OFFSET);
  assert.equal(box.right, 687, 'right-aligned to the button');
});

test('a transcript taller than the screen is capped and scrolls inside', () => {
  setScreen(390, 844);
  const box = place(button(234, 500), 322, 3000);
  assert.ok(onScreen(box, 390, 844), JSON.stringify(box));
  assert.ok(box.maxH < 3000);
});

test('every content size and button position fits (grid sweep)', () => {
  for (const [w, h] of [
    [320, 568],
    [390, 844],
    [1280, 800],
  ]) {
    setScreen(w, h);
    for (let x = 0; x <= w - 32; x += 37) {
      for (let y = 0; y <= h - 32; y += 41) {
        for (const [cw, ch] of [
          [180, 60],
          [Math.min(322, w - 16), 414],
          [Math.min(322, w - 16), 2000],
        ]) {
          const box = place(button(x, y), cw, ch);
          assert.ok(
            onScreen(box, w, h),
            `${w}x${h} btn(${x},${y}) ${cw}x${ch} -> ${JSON.stringify(box)}`
          );
        }
      }
    }
  }
});
