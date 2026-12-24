#!/usr/bin/env node
/** When a freshly opened app may reload itself into a new version. npm run test:app-update */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mayReloadByItself } from '../src/app-update.ts';

const fresh = { openForMs: 3000, touched: false, sinceLastAutoReloadMs: Infinity };

test('only a just-opened, untouched app reloads itself, and never in a loop', () => {
  assert.equal(mayReloadByItself(fresh), true);
  assert.equal(mayReloadByItself({ ...fresh, touched: true }), false);
  assert.equal(mayReloadByItself({ ...fresh, openForMs: 60_000 }), false);
  assert.equal(mayReloadByItself({ ...fresh, sinceLastAutoReloadMs: 5000 }), false);
});
