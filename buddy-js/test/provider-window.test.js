import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPollinationsGateway } from '../src/brain/gateways/pollinations.js';

test('pollinations: the default window matches the free Classic API 16k-character ceiling', () => {
  const gw = createPollinationsGateway({}, { chatMs: 1000 });
  assert.equal(gw.ctxLimit, 4000);
});

test('pollinations: an explicit ctxLimit still wins', () => {
  const gw = createPollinationsGateway({ ctxLimit: 9000 }, { chatMs: 1000 });
  assert.equal(gw.ctxLimit, 9000);
});
