import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { refinementBudget, refinementGate, reviewCandidate } from '../src/agent/refinement.js';
import { createChat } from '../src/agent/chat.js';
import { fetchDocs, resetDocsState } from '../src/tools/docs.js';

const harness = { systemprompt: '', memory: '', toolGuidance: '', guardrails: '' };
function fake(script, calls = []) { return { order: ['a', 'b'], async chat(messages, opts) { calls.push({ messages, opts }); const x = script.shift(); if (x instanceof Error) throw x; return { text: x, gateway: 'a', model: 'mock' }; } }; }
const root = () => fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-refine-'));

test('refinement budget is opt-in, adaptive and bounded', () => {
  assert.equal(refinementBudget('implement a complex change'), 0);
  assert.equal(refinementBudget('hello', { enabled: true }), 0);
  assert.equal(refinementBudget('debug this', { enabled: true, maxPasses: 99 }), 3);
});
test('gate requires evidence, concrete issue and bounded confidence', () => {
  assert.equal(refinementGate({ action: 'replace', confidence: 0.9, issue: 'wrong', evidence: '' }).action, 'preserve');
  assert.equal(refinementGate({ action: 'replace', confidence: 4, issue: 'wrong', evidence: 'failure' }).action, 'preserve');
  assert.equal(refinementGate({ action: 'investigate', confidence: 0.9, issue: 'no tests', evidence: 'no test output' }).action, 'investigate');
});
test('review failures and malformed JSON preserve the candidate', async () => {
  assert.equal((await reviewCandidate({ router: fake([new Error('offline')]), task: 'x', candidate: 'y' })).reason, 'review unavailable');
  assert.equal((await reviewCandidate({ router: fake(['bad']), task: 'x', candidate: 'y' })).action, 'preserve');
});
test('chat reviews a complex answer, then uses the normal gated tool path', async () => {
  const calls = [], events = [], approvals = [];
  const router = fake(['{"tool":"say","message":"done"}', '{"action":"investigate","confidence":0.9,"issue":"missing verification","evidence":"no test result"}', '{"tool":"edit","args":{}}', '{"tool":"say","message":"not edited"}', '{"action":"preserve"}'], calls);
  let ran = false;
  const chat = createChat({ router, root: root(), harness, tools: [{ name: 'edit', description: '', risky: true, run: async () => { ran = true; return 'ok'; } }], approval: async (a) => { approvals.push(a); return 'no'; }, refinement: { enabled: true, maxPasses: 1, verificationChain: ['b', 'a'] }, onEvent: (e) => events.push(e) });
  const result = await chat.turn('implement this change and verify it');
  assert.equal(result.said, 'not edited');
  assert.equal(ran, false);
  assert.equal(approvals.length, 1);
  assert.deepEqual(calls[1].opts.chain, ['b', 'a']);
  assert.equal(events.find((e) => e.type === 'refinement').action, 'investigate');
  assert.equal(calls.length, 5);
});
test('simple, image, and plan turns do not invoke a text-only reviewer', async () => {
  for (const [task, opts, modes] of [['hi', {}, null], ['implement this', { images: [{ dataUrl: 'data:image/png;base64,AA==', name: 'x' }] }, null], ['implement this', {}, { plan: true }]]) {
    const calls = [];
    const chat = createChat({ router: fake(['{"tool":"say","message":"ok"}'], calls), root: root(), harness, tools: [], refinement: { enabled: true }, modes });
    await chat.turn(task, opts);
    assert.equal(calls.length, 1);
  }
});
test('documentation cache respects differing response limits', async () => {
  resetDocsState(); let calls = 0;
  const fetchImpl = async () => { calls++; return { ok: true, body: '<p>' + 'x'.repeat(500) + '</p>' }; };
  const a = await fetchDocs('demo', '', { maxChars: 30, fetchImpl });
  const b = await fetchDocs('demo', '', { maxChars: 100, fetchImpl });
  const c = await fetchDocs('demo', '', { maxChars: 100, fetchImpl });
  assert.equal(a.text.length, 30); assert.equal(b.text.length, 100); assert.equal(c.cached, true); assert.equal(calls, 2);
});

test('recall cache invalidates on same-length edits and deletion', async () => {
  const { recallLessons, experienceFile } = await import('../src/lessons.js');
  const dir = root(), file = experienceFile(dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const entry = (word) => `## fix\n- cue: ${word}\n- lesson: ${word} lesson\n`;
  fs.writeFileSync(file, entry('alpha'));
  assert.equal(recallLessons(dir, 'alpha').matches.length, 1);
  assert.equal(recallLessons(dir, 'alpha').matches.length, 1);
  fs.writeFileSync(file, entry('bravo'));
  assert.equal(recallLessons(dir, 'alpha').matches.length, 0);
  assert.equal(recallLessons(dir, 'bravo').matches.length, 1);
  fs.unlinkSync(file);
  assert.equal(recallLessons(dir, 'bravo').reason, 'no experience file yet');
});

test('repository scope refuses prefix siblings and symlink escapes', async (t) => {
  const { LocalRepo } = await import('../src/tools/repo.js');
  const parent = root(), repoDir = path.join(parent, 'repo'), sibling = path.join(parent, 'repo-other');
  fs.mkdirSync(repoDir); fs.mkdirSync(sibling); fs.writeFileSync(path.join(sibling, 'secret'), 'private');
  const repo = new LocalRepo(repoDir);
  assert.throws(() => repo.resolveSafe('../repo-other/secret'), /escapes/);
  try { fs.symlinkSync(sibling, path.join(repoDir, 'link'), 'dir'); } catch (e) { t.diagnostic(`symlink test unavailable: ${e.code}`); return; }
  assert.throws(() => repo.resolveSafe('link/secret'), /escapes/);
  assert.throws(() => repo.resolveSafe('link/new-file'), /escapes/);
  assert.equal(repo.readFile('link/secret'), null);
});

test('risky tool execution invalidates the repo-map cache even on failure', async () => {
  let refreshes = 0; const map = () => ''; map.refresh = () => refreshes++;
  const chat = createChat({ router: fake(['{"tool":"edit","args":{}}', '{"tool":"say","message":"ok"}']), root: root(), harness, repoMap: map,
    tools: [{ name: 'edit', description: '', risky: true, run: async () => 'ERROR: partial failure' }], approval: async () => 'yes' });
  await chat.turn('edit'); assert.equal(refreshes, 1);
});

test('repository scope refuses dangling links that could redirect writes', async (t) => {
  const { LocalRepo } = await import('../src/tools/repo.js');
  const parent = root(), dir = path.join(parent, 'repo'); fs.mkdirSync(dir);
  try { fs.symlinkSync(path.join(parent, 'not-yet-created'), path.join(dir, 'link')); } catch (e) { t.diagnostic(`symlink unavailable: ${e.code}`); return; }
  assert.throws(() => new LocalRepo(dir).resolveSafe('link'));
});

test('identical consecutive candidate stops review churn', async () => {
  const calls = [], events = [];
  const chat = createChat({ router: fake(['{"tool":"say","message":"same"}', '{"action":"modify","confidence":0.9,"issue":"missing detail","evidence":"answer omits detail"}', '{"tool":"say","message":"same"}'], calls), root: root(), harness, tools: [], refinement: { enabled: true, maxPasses: 3 }, onEvent: e => events.push(e) });
  assert.match((await chat.turn('implement this')).said, /candidate unchanged after critique/);
  assert.equal(calls.length, 3);
  assert.equal(events.at(-2).reason, 'unchanged candidate');
});


test('final answer is independently checked after a revision within a strict budget', async () => {
  const calls = [];
  const chat = createChat({ router: fake(['{"tool":"say","message":"first"}', '{"action":"modify","confidence":0.9,"issue":"incorrect","evidence":"contradicts task"}', '{"tool":"say","message":"second"}', '{"action":"investigate","confidence":0.9,"issue":"still unsupported","evidence":"no tests"}'], calls), root: root(), harness, tools: [], refinement: { enabled: true, maxPasses: 1 } });
  const out = await chat.turn('implement and verify');
  assert.match(out.said, /Advisory review unresolved: still unsupported/);
  assert.equal(out.advisory.status, 'unresolved');
  assert.equal(calls.length, 4);
});

test('visual review forwards images only when enabled with strict vision requirement', async () => {
  const calls = [];
  const chat = createChat({ router: fake(['{"tool":"say","message":"a screenshot"}', '{"action":"preserve"}'], calls), root: root(), harness, tools: [], refinement: { enabled: true, vision: true } });
  const out = await chat.turn('What is this?', { images: [{ name: 'screen.png', dataUrl: 'data:image/png;base64,AA==' }] });
  assert.equal(out.advisory.status, 'reviewed');
  assert.equal(calls[1].opts.requireVision, true);
  assert.equal(calls[1].messages[1].content[1].image_url.url, 'data:image/png;base64,AA==');
});

test('strict vision routing never falls through to text-only gateways', async () => {
  const { GatewayRouter } = await import('../src/brain/router.js');
  let textCalls = 0;
  const vision = { vision: true, async chat() { throw new Error('vision down'); } };
  const text = { async chat() { textCalls++; return { text: 'not seen' }; } };
  const router = new GatewayRouter(new Map([['vision', vision], ['text', text]]), { gatewayOrder: ['vision', 'text'], maxRoundTrips: 1 });
  assert.deepEqual(router.capabilities().map((c) => c.vision), [true, false]);
  await assert.rejects(router.chat([{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }] }], { requireVision: true }));
  assert.equal(textCalls, 0);
});

test('ordinary image fallback clearly warns the user when image was omitted', async () => {
  const { GatewayRouter } = await import('../src/brain/router.js');
  const adapter = { chat: async () => ({ text: '{"tool":"say","message":"I see a cat"}' }) };
  const router = new GatewayRouter(new Map([['text', adapter]]), { gatewayOrder: ['text'], maxRoundTrips: 1 });
  const chat = createChat({ router, root: root(), harness, tools: [] });
  const out = await chat.turn('what is this?', { images: [{ name: 'x.png', dataUrl: 'data:image/png;base64,AA==' }] });
  assert.match(out.said, /Image omitted/);
});

test('operator role routing keeps configured fallbacks and honors a pin', async () => {
  const { classifyRole, roleChain } = await import('../src/brain/roles.js');
  assert.equal(classifyRole({ index: 1 }), 'planning');
  assert.equal(classifyRole({ index: 3, lastTool: 'fs_write' }), 'coding');
  assert.equal(classifyRole({ hasImages: true }), 'vision');
  assert.deepEqual(roleChain('coding', { coding: ['b', 'unknown', 'b'] }, ['a', 'b', 'c']), ['b', 'a', 'c']);
  assert.deepEqual(roleChain('coding', { coding: ['b'] }, ['a', 'b', 'c'], 'c'), ['c', 'b', 'a']);
  assert.equal(roleChain('coding', { coding: ['unknown'] }, ['a', 'b']), null);
  const calls = [], events = [];
  const chat = createChat({ router: fake(['{"tool":"say","message":"done"}'], calls), root: root(), harness, tools: [], providerRoles: { planning: ['b'] }, onEvent: e => events.push(e) });
  await chat.turn('hello');
  assert.deepEqual(calls[0].opts.chain, ['b', 'a']);
  assert.equal(events.find(e => e.type === 'roleRoute').role, 'planning');
});
