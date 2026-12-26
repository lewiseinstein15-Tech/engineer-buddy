// v0.70.0 — the resilient-brain wave: local budget visibility, alias
// normalization, multiline paste and resumable benchmark evidence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UsageTracker } from '../src/inference/usage.js';
import { renderBrainBudget } from '../src/doctor.js';
import { normalizePollinationsModel } from '../src/brain/gateways/pollinations.js';
import { DIMENSIONS, latestBenchmarkDir, runBenchmark, scorecardText } from '../src/benchmark.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'v070-'));

test('usage: budget reports observed counts, remaining room and the honest reason', () => {
  const now = Date.UTC(2026, 11, 18, 7, 0, 0);
  const usage = new UsageTracker({ root: tmp(), now: () => now, persist: false });
  usage.record('blockrun', { tokens: 12, at: now, model: 'free/model' });
  usage.record('blockrun', { tokens: 8, at: now });
  const b = usage.budget('blockrun', { rpm: 2, rph: 10 }, now);
  assert.equal(b.used.rpm, 2);
  assert.equal(b.used.rph, 2);
  assert.equal(b.remaining.rpm, 0);
  assert.equal(b.exhausted, true);
  assert.match(b.reason, /rpm quota reached \(2\/2\)/);
  assert.equal(b.lastModel, 'free/model');
});

test('usage: a 429 parks the budget even when local counters have room', () => {
  const now = Date.UTC(2026, 11, 18, 7, 0, 0);
  const usage = new UsageTracker({ root: tmp(), now: () => now, persist: false });
  usage.noteRateLimit('kilo', 30000, { at: now, error: 'kilo: HTTP 429' });
  const b = usage.budget('kilo', { rph: 200 }, now);
  assert.equal(b.exhausted, true);
  assert.equal(b.rateLimitedForSecs, 30);
  assert.match(b.reason, /rate limited for ~30s/);
  assert.match(b.lastError, /HTTP 429/);
});

test('doctor: brain budget renders documented ceilings and the last observed state', () => {
  const text = renderBrainBudget([
    { name: 'blockrun', circuitOpen: false, budget: { quota: { rpm: 10, rph: 100 }, used: { rpm: 2, rph: 7 }, lastModel: 'free/model' } },
    { name: 'kilo', circuitOpen: true, openForSecs: 12, budget: { quota: { rph: 200 }, used: { rph: 3 }, lastError: 'kilo: HTTP 429' } },
  ]);
  assert.match(text, /blockrun\s+2\/10 rpm · 7\/100 rph\s+ready/);
  assert.match(text, /kilo\s+3\/200 rph\s+circuit open 12s/);
  assert.match(text, /last model: free\/model/);
  assert.match(text, /last error: kilo: HTTP 429/);
  assert.match(text, /429 always wins/);
});

test('pollinations: every historical free alias normalizes to the live Classic model', () => {
  for (const alias of ['openai', 'openai-fast', 'openai/gpt-6-luna:classic', 'gpt-6-luna-classic', 'GPT-6-Luna']) {
    assert.equal(normalizePollinationsModel(alias), 'openai');
  }
  assert.equal(normalizePollinationsModel('custom-model'), 'custom-model');
  assert.equal(normalizePollinationsModel(''), 'openai');
});

function fakePass(ctx) {
  fs.mkdirSync(ctx.dir, { recursive: true });
  const file = path.join(ctx.dir, 'artifact.json');
  fs.writeFileSync(file, JSON.stringify({ dim: ctx.dim.id }), 'utf8');
  return { status: 'PASS', reason: 'injected pass', evidence: [file] };
}

function fakeRunners(calls) {
  const runners = {};
  for (const d of DIMENSIONS) {
    if (d.id === 'evidence') continue;
    runners[d.id] = (ctx) => {
      calls[d.id] = (calls[d.id] || 0) + 1;
      return fakePass(ctx);
    };
  }
  return runners;
}

test('benchmark resume: reuses PASS rows, copies evidence and reruns only the gap', async () => {
  const root = tmp();
  const calls = {};
  const runners = fakeRunners(calls);
  const first = await runBenchmark({ root, probeBrain: async () => ({ ok: true, gateway: 'injected' }), runners });
  assert.equal(first.passed, DIMENSIONS.length);
  const before = { ...calls };
  let probed = false;
  const second = await runBenchmark({
    root,
    resume: true,
    resumeFrom: first.benchDir,
    probeBrain: async () => { probed = true; return { ok: false, reason: 'must not probe a fully reused run' }; },
    runners,
  });
  assert.equal(second.passed, DIMENSIONS.length);
  assert.equal(second.resumedFrom, first.benchDir);
  assert.equal(probed, false, 'no live dimension reran, so the brain was not probed');
  assert.deepEqual(calls, before, 'only the mechanical evidence audit reran');
  for (const r of second.results) {
    assert.ok(r.evidence.length > 0, `${r.id} kept evidence`);
    for (const p of r.evidence) assert.ok(path.resolve(p).startsWith(path.resolve(second.benchDir) + path.sep), `${r.id} evidence is contained`);
  }
  assert.equal(second.results.find((r) => r.id === 'evidence').status, 'PASS');
  assert.ok(latestBenchmarkDir(root));
  const card = JSON.parse(fs.readFileSync(path.join(second.benchDir, 'scorecard.json'), 'utf8'));
  assert.equal(card.resumedFrom, first.benchDir);
  assert.equal(card.passed, DIMENSIONS.length);
});

test('benchmark resume: a prior FAIL is rerun and a new PASS replaces it', async () => {
  const root = tmp();
  const calls = {};
  const runners = fakeRunners(calls);
  const failResearch = (ctx) => {
    calls.research = (calls.research || 0) + 1;
    const file = path.join(ctx.dir, 'failed.json');
    fs.mkdirSync(ctx.dir, { recursive: true });
    fs.writeFileSync(file, '{}', 'utf8');
    return { status: 'FAIL', reason: 'injected failure', evidence: [file] };
  };
  const first = await runBenchmark({
    root,
    probeBrain: async () => ({ ok: true, gateway: 'injected' }),
    runners: { ...runners, research: failResearch },
  });
  assert.equal(first.failed, 1);
  const second = await runBenchmark({
    root,
    resume: true,
    resumeFrom: first.benchDir,
    dims: ['research'],
    probeBrain: async () => ({ ok: true, gateway: 'injected' }),
    runners,
  });
  assert.equal(second.failed, 0);
  assert.equal(second.passed, DIMENSIONS.length);
  assert.equal(calls.research, 2, 'the failed dimension ran once per scorecard');
  assert.equal(second.results.length, DIMENSIONS.length, 'resume keeps the complete contract');
});

test('benchmark: the summary says exhausted mid-run, not unreachable, when the probe passed', () => {
  const text = scorecardText(
    [{ id: 'verify', title: 'VERIFY', kind: 'live', status: 'SKIP', reason: 'all gateways failed after 2 round-trips' }],
    { passed: 0, failed: 0, skipped: 1, score: 0, benchDir: '/tmp/bench', fast: false, brain: { ok: true } },
  );
  assert.match(text, /1 skipped honestly \(brain exhausted mid-run\)/);
  assert.doesNotMatch(text, /brain unreachable/);
});
