import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { modelPlan, modelReview, supervise } from '../src/agent/supervisor.js';
import { runOpenHands } from '../src/workers/openhands.js';
import { collectEvidence, requireCleanGit } from '../src/workers/evidence.js';
const router = (result) => ({ chat: async () => ({ text: JSON.stringify(result) }) });
const sample = () => [{ id: '1', title: 'Implement', acceptance: 'test passes', depends_on: [], status: 'pending', attempts: 0 }, { id: '2', title: 'Document', acceptance: 'docs updated', depends_on: ['1'], status: 'pending', attempts: 0 }];

test('planner requires valid dependency-ordered tickets and criteria', async () => {
  assert.equal((await modelPlan(router({ tickets: sample() }), 'task')).length, 2);
  await assert.rejects(modelPlan(router({ tickets: [{ id: '1', title: 'x', acceptance: 'y', depends_on: ['2'] }] }), 'task'), /invalid/);
  await assert.rejects(modelPlan(router({ tickets: [] }), 'task'), /valid/);
});

test('supervisor sends failed verification feedback, retries, reviews and approves in dependency order', async () => {
  let verifies = 0; const calls = [], events = [];
  const result = await supervise({ task: 'build', plan: async () => sample(), retries: 1,
    work: async ({ ticket, feedback }) => { calls.push([ticket.id, feedback]); return { ok: true }; },
    verify: async () => ++verifies === 1 ? { ok: false, tail: 'assertion failed' } : { ok: true },
    evidence: async () => ({ diff: 'change' }), review: async () => ({ decision: 'approve', reason: 'criteria met' }), onEvent: (e) => events.push(e.type),
  });
  assert.equal(result.complete, true); assert.equal(result.tickets[0].attempts, 2);
  assert.match(calls[1][1], /assertion failed/); assert.deepEqual(calls.map((c) => c[0]), ['1', '1', '2']);
  assert.ok(events.includes('retry')); assert.equal(events.filter((x) => x === 'approved').length, 2);
});

test('worker failure blocks dependent tickets without running verification', async () => {
  let verified = false;
  const result = await supervise({ task: 'x', plan: async () => sample(), work: async () => ({ ok: false, reason: 'missing' }), verify: async () => { verified = true; }, evidence: async () => ({}), review: async () => ({}) });
  assert.equal(result.complete, false); assert.equal(verified, false); assert.deepEqual(result.tickets.map((t) => t.status), ['blocked', 'blocked']);
});

test('malformed review rejects and cannot approve merely because tests pass', async () => {
  assert.equal((await modelReview(router({ decision: 'approve' }), { task: 'x', ticket: {}, evidence: {}, verify: { ok: true } })).decision, 'reject');
  const result = await supervise({ task: 'x', plan: async () => sample().slice(0, 1), retries: 0, work: async () => ({ ok: true }), verify: async () => ({ ok: true }), evidence: async () => ({}), review: async () => ({ decision: 'approve' }) });
  assert.equal(result.complete, false);
});

test('CLI adapter streams event categories and rejects missing executables', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-worker-'));
  const fake = path.join(dir, 'worker');
  if (process.platform === 'win32') return;
  fs.writeFileSync(fake, '#!/usr/bin/env node\nconsole.log(JSON.stringify({kind:"ActionEvent",secret:"should-not-be-reported"}));\n'); fs.chmodSync(fake, 0o755);
  const events = []; const result = await runOpenHands({ root: dir, prompt: 'x', command: fake, onEvent: (e) => events.push(e) });
  assert.equal(result.ok, true); assert.deepEqual(events, [{ type: 'workerEvent', kind: 'ActionEvent' }]);
  assert.equal((await runOpenHands({ root: dir, prompt: 'x', command: path.join(dir, 'missing') })).ok, false);
});

test('git evidence captures tracked and untracked changes and blocks secrets', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-evidence-'));
  execFileSync('git', ['init', '-q'], { cwd: dir }); execFileSync('git', ['config', 'user.email', 'a@b'], { cwd: dir }); execFileSync('git', ['config', 'user.name', 'test'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'a'), 'before'); execFileSync('git', ['add', 'a'], { cwd: dir }); execFileSync('git', ['commit', '-qm', 'init'], { cwd: dir });
  requireCleanGit(dir); fs.writeFileSync(path.join(dir, 'a'), 'after'); fs.writeFileSync(path.join(dir, 'new.txt'), 'new content');
  assert.throws(() => requireCleanGit(dir), /clean/); const evidence = collectEvidence(dir);
  assert.match(evidence.diff, /after/); assert.match(evidence.diff, /new content/);
  fs.writeFileSync(path.join(dir, '.env'), 'secret'); assert.throws(() => collectEvidence(dir), /protected/);
});

test('final review rejects regressions after all ticket approvals', async () => {
  let reviews = 0;
  const result = await supervise({ task: 'x', plan: async () => sample(), work: async () => ({ ok: true }), verify: async () => ({ ok: true }), evidence: async () => ({ diff: 'x' }), review: async () => ++reviews === 3 ? { decision: 'reject', reason: 'final task incomplete' } : { decision: 'approve', reason: 'ok' } });
  assert.equal(result.complete, false); assert.equal(result.finalReview.reason, 'final task incomplete');
});

test('model approval requires an exact quote from the supplied diff', async () => {
  const ctx = { task:'x', ticket:{}, evidence:{diff:'+function add(a, b) { return a + b; }'}, verify:{ok:true} };
  assert.equal((await modelReview(router({decision:'approve',reason:'done',evidence_quote:'invented quote'}),ctx)).decision,'reject');
  const pass=await modelReview(router({decision:'approve',reason:'implemented',evidence_quote:'return a + b;'}),ctx);
  assert.equal(pass.decision,'approve'); assert.match(pass.reason,/return a \+ b/);
});
