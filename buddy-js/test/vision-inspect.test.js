import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalScope, buildLocalTools } from '../src/tools/local.js';
import { createChat } from '../src/agent/chat.js';
import { createInspectImageTool } from '../src/tools/vision.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const root = () => fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-view-'));
const harness = { systemprompt: '', memory: '', toolGuidance: '', guardrails: '' };

test('local image inspector validates files, scope, and size; no bytes in output', async () => {
  const dir = root(); const scope = new LocalScope(dir); const tool = createInspectImageTool({ scope });
  fs.writeFileSync(path.join(dir, 'screen.png'), png);
  let sent = null;
  const result = await tool.run({ path: 'screen.png' }, { attachImage: (url) => { sent = url; return 'TOKEN'; } });
  assert.match(result, /TOKEN/); assert.doesNotMatch(result, /base64/); assert.match(sent, /^data:image\/png;base64,/);
  assert.match(await tool.run({ path: 'screen.png' }), /only in a vision-enabled chat/);
  assert.match(await tool.run({ path: '../outside.png' }, { attachImage: () => '' }), /ERROR/);
  fs.writeFileSync(path.join(dir, 'invalid.png'), 'not an image');
  assert.match(await tool.run({ path: 'invalid.png' }, { attachImage: () => '' }), /header/);
  fs.writeFileSync(path.join(dir, 'huge.png'), Buffer.alloc(5_000_001));
  assert.match(await tool.run({ path: 'huge.png' }, { attachImage: () => '' }), /at most/);
  assert.match(await tool.run({ path: '.env.png' }, { attachImage: () => '' }), /secrets|protected/);
});

test('approved image tool sends real pixels on next model call, not in transcript or event', async () => {
  const dir = root(); fs.writeFileSync(path.join(dir, 'screen.png'), png); const scope = new LocalScope(dir);
  const tool = buildLocalTools({ scope }).find((x) => x.name === 'inspect_image'); assert.ok(tool);
  const calls = [], events = []; let approvals = 0;
  const router = { order: ['fake'], async chat(messages) { calls.push(messages); return { text: calls.length === 1 ? '{"tool":"inspect_image","args":{"path":"screen.png"}}' : '{"tool":"say","message":"inspected"}', gateway: 'fake' }; } };
  const chat = createChat({ root: dir, harness, router, tools: [tool], approval: async () => { approvals++; return 'yes'; }, onEvent: (e) => events.push(e) });
  const out = await chat.turn('Inspect the screenshot');
  assert.equal(out.said, 'inspected'); assert.equal(approvals, 1);
  const part = calls[1].flatMap((m) => Array.isArray(m.content) ? m.content : []).find((p) => p.type === 'image_url');
  assert.equal(part.image_url.url, `data:image/png;base64,${png.toString('base64')}`);
  assert.doesNotMatch(JSON.stringify(chat.messages), /base64/); assert.doesNotMatch(JSON.stringify(events), /base64/);
});

test('denied image inspection never sends pixels to a provider', async () => {
  const dir = root(); fs.writeFileSync(path.join(dir, 'screen.png'), png);
  const calls = []; const tool = createInspectImageTool({ scope: new LocalScope(dir) });
  const router = { order: ['fake'], async chat(messages) { calls.push(messages); return { text: calls.length === 1 ? '{"tool":"inspect_image","args":{"path":"screen.png"}}' : '{"tool":"say","message":"denied"}' }; } };
  const chat = createChat({ root: dir, harness, router, tools: [tool], approval: async () => 'no' });
  await chat.turn('inspect screenshot');
  assert.doesNotMatch(JSON.stringify(calls), /data:image/);
});

test('image inspector refuses symlinks outside workspace', async (t) => {
  const parent = root(), dir = path.join(parent, 'repo'); fs.mkdirSync(dir); fs.writeFileSync(path.join(parent, 'secret.png'), png);
  try { fs.symlinkSync(path.join(parent, 'secret.png'), path.join(dir, 'link.png')); } catch (e) { t.diagnostic(`symlink unavailable: ${e.code}`); return; }
  const tool = createInspectImageTool({ scope: new LocalScope(dir) });
  let attached = false; const result = await tool.run({ path: 'link.png' }, { attachImage: () => { attached = true; } });
  assert.match(result, /ERROR/); assert.equal(attached, false);
});

test('image tokens remain unique after side-store eviction', async () => {
  const dir = root(); const router = { order: ['fake'], async chat() { return { text: '{"tool":"say","message":"ok"}' }; } };
  const chat = createChat({ root: dir, harness, router, tools: [], charBudget: 1000000 });
  for (let i = 0; i < 12; i++) await chat.turn('image', { images: [{ name: 'x.png', dataUrl: `data:image/png;base64,${png.toString('base64')}` }] });
  const tokens = chat.messages.flatMap(m => typeof m.content === 'string' ? m.content.match(/⟪img:[^⟫]+⟫/g) || [] : []);
  assert.equal(tokens.length, 12); assert.equal(new Set(tokens).size, 12);
});

test('image inspection fails closed without an approval handler or explicit policy', async () => {
  const dir = root(); fs.writeFileSync(path.join(dir, 'screen.png'), png);
  const calls = [], events = []; const tool = createInspectImageTool({ scope: new LocalScope(dir) });
  const router = { order: ['fake'], async chat(messages) { calls.push(messages); return { text: calls.length === 1 ? '{"tool":"inspect_image","args":{"path":"screen.png"}}' : '{"tool":"say","message":"denied"}' }; } };
  const chat = createChat({ root: dir, harness, router, tools: [tool], onEvent: e => events.push(e) });
  await chat.turn('inspect');
  assert.equal(events.find(e => e.type === 'tool').denied, true);
  assert.doesNotMatch(JSON.stringify(calls), /data:image/);
});

test('ambiguous approval is not consent to transmit an image', async () => {
  const dir = root(); fs.writeFileSync(path.join(dir, 'screen.png'), png); const calls = [], events = [];
  const router = { order: ['fake'], async chat(messages) { calls.push(messages); return { text: calls.length === 1 ? '{"tool":"inspect_image","args":{"path":"screen.png"}}' : '{"tool":"say","message":"done"}' }; } };
  const chat = createChat({ root: dir, harness, router, tools: [createInspectImageTool({ scope: new LocalScope(dir) })], approval: async () => null, onEvent: e => events.push(e) });
  await chat.turn('inspect'); assert.equal(events.find(e => e.type === 'tool').denied, true); assert.doesNotMatch(JSON.stringify(calls), /data:image/);
});
