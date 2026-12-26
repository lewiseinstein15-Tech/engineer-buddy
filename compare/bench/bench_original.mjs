#!/usr/bin/env node
// bench_original.mjs — microbenchmarks for the Node implementation of Buddy Code.
//
// Every number is wall-clock around a real loop over real code from
// src/. The corpus and the rule set are the same ones the Rattle
// implementation uses (`buddy bench`), so the two reports line up key for key.
//
//   node compare/bench/bench_original.mjs [iterations]
//
// Prints one JSON object on stdout. Diagnostics go to stderr.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
// The original lives either beside this repo (a dev checkout) or inside it as
// `buddy-js/` (the deliverable layout).
const repo = [
  process.env.BUDDY_ORIG,
  path.resolve(here, '..', '..', 'buddy-js'),
  path.resolve(here, '..', '..', '..', 'buddy-original'),
].filter(Boolean).find((candidate) => fs.existsSync(path.join(candidate, 'src', 'index.js')));
if (!repo) {
  console.error('the original implementation was not found; set BUDDY_ORIG to its checkout');
  process.exit(1);
}
const iterations = Number(process.argv[2] || 2000);

const { extractJson } = await import(path.join(repo, 'src/util.js'));
const { evaluatePermission, globMatch } = await import(path.join(repo, 'src/permissions.js'));
const { parseUnifiedDiff, renderDiffDigest } = await import(path.join(repo, 'src/diff.js'));
const { runBash } = await import(path.join(repo, 'src/tools/local.js'));

const CORPUS = [
  '{"tool":"fs_read","args":{"path":"src/main.js"}}',
  'Sure! Here is the call: {"tool":"bash","args":{"command":"npm test"}} — done.',
  '```json\n{"tool":"finish","result":{"summary":"ok"}}\n```',
  '{"tool":"fs_write","args":{"path":"a.txt","content":"line\\nwith }{ braces"}}',
  '{"tool":"todo","args":{"items":[{"id":"1"},{"id":"2"}]},}',
  'prose with no json at all, which must fail cleanly',
];

const PERMS = {
  allow: ['fs_write(docs/**)', 'bash(git *)', 'Bash(npm test)'],
  deny: ['fs_write(.env*)', 'bash(rm *)'],
  defaultMode: 'ask',
};

const ms = (started) => Number(process.hrtime.bigint() - started) / 1e6;
const round3 = (v) => Math.round(v * 1000) / 1000;

function runOnce(fn) {
  const started = process.hrtime.bigint();
  fn();
  return ms(started);
}

// ── protocol ────────────────────────────────────────────────────────────────
let parsed = 0;
let failed = 0;
const protocolMs = runOnce(() => {
  for (let i = 0; i < iterations; i++) {
    CORPUS.forEach((text, index) => {
      let ok = false;
      try {
        // extractJson returns an envelope: {ok, value} or {ok:false, error}.
        const value = extractJson(text);
        ok = value?.ok === true;
      } catch {
        ok = false;
      }
      // The final entry is prose on purpose: a clean failure is a pass.
      if (ok !== (index === CORPUS.length - 1)) parsed++;
      else failed++;
    });
  }
});

// ── policy ──────────────────────────────────────────────────────────────────
const writeArgs = { path: 'docs/a.md', content: 'x' };
const readArgs = { path: 'docs/a.md' };
let allowed = 0;
const policyMs = runOnce(() => {
  for (let i = 0; i < iterations; i++) {
    if (evaluatePermission(PERMS, 'fs_write', writeArgs) === 'allow') allowed++;
    evaluatePermission(PERMS, 'fs_read', readArgs);
  }
});

// ── diff ────────────────────────────────────────────────────────────────────
const sampleDiff = [
  'diff --git a/src/a.js b/src/a.js',
  '--- a/src/a.js',
  '+++ b/src/a.js',
  '@@ -1,3 +1,4 @@',
  ' keep',
  '-old',
  '+new',
  '+extra',
  ' tail',
  '',
].join('\n');
const diffMs = runOnce(() => {
  for (let i = 0; i < iterations; i++) {
    const files = parseUnifiedDiff(sampleDiff);
    renderDiffDigest(files);
  }
});

// ── edits ───────────────────────────────────────────────────────────────────
// The real edit tool path (LocalScope.replace) on the same 80-line body the
// Rattle dispatcher edits, so the number is tool latency, not string work.
const { LocalScope } = await import(path.join(repo, 'src/tools/local.js'));
const editRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-bench-edit-'));
const editScope = new LocalScope(editRoot);
const editBody = Array.from({ length: 80 }, (_, i) => `line ${i}`).join('\n');
fs.writeFileSync(path.join(editRoot, 'body.txt'), editBody);
const editMs = runOnce(() => {
  for (let i = 0; i < iterations; i++) {
    const [find, replace] = i % 2 === 0 ? ['line 40', 'line forty'] : ['line forty', 'line 40'];
    editScope.replace('body.txt', find, replace);
  }
});
fs.rmSync(editRoot, { recursive: true, force: true });

// ── glob ────────────────────────────────────────────────────────────────────
let globHits = 0;
const globMs = runOnce(() => {
  for (let i = 0; i < iterations; i++) {
    if (globMatch('docs/**', 'docs/a/b.md')) globHits++;
  }
});

// ── file operations ─────────────────────────────────────────────────────────
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-bench-'));
const fileCount = Math.min(iterations, 300);
const payload = 'x'.repeat(256);
let bytes = 0;
const fsMs = runOnce(() => {
  for (let i = 0; i < fileCount; i++) {
    const file = path.join(temp, `f${i}.txt`);
    fs.writeFileSync(file, payload);
    bytes += fs.readFileSync(file, 'utf8').length;
  }
});
fs.rmSync(temp, { recursive: true, force: true });

// ── shell tool ──────────────────────────────────────────────────────────────
// A throwaway repository, so both implementations run `git status` on the same
// amount of work instead of on whatever their own checkout happens to contain.
const shellRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-bench-shell-'));
spawnSync('git', ['init', '-q', shellRoot], { stdio: 'ignore' });
const shellRuns = 3;
const shellMs = runOnce(() => {
  for (let i = 0; i < shellRuns; i++) {
    runBash('git status', { cwd: shellRoot, timeoutMs: 30000 });
  }
});
fs.rmSync(shellRoot, { recursive: true, force: true });

// ── startup and peak RSS ────────────────────────────────────────────────────
function spawnMeasured(args) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    const child = spawn(process.execPath, args, { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] });
    let peak = 0;
    const poll = setInterval(() => {
      try {
        const status = fs.readFileSync(`/proc/${child.pid}/status`, 'utf8');
        const match = /VmRSS:\s+(\d+) kB/.exec(status);
        if (match) peak = Math.max(peak, Number(match[1]));
      } catch {
        /* the process may have exited between polls */
      }
    }, 2);
    child.on('close', (code) => {
      clearInterval(poll);
      resolve({ ms: ms(started), peakKb: peak, code });
    });
  });
}

const startup = [];
for (let i = 0; i < 5; i++) startup.push(await spawnMeasured([path.join(repo, 'src/index.js'), '--version']));
const startupTimes = startup.map((s) => s.ms).sort((a, b) => a - b);
const peakKb = Math.max(...startup.map((s) => s.peakKb));

const report = {
  implementation: 'node',
  node: process.version,
  iterations,
  protocol_ms: round3(protocolMs),
  protocol_ok: parsed,
  protocol_failed: failed,
  policy_ms: round3(policyMs),
  policy_allowed: allowed,
  diff_ms: round3(diffMs),
  edit_ms: round3(editMs),
  glob_ms: round3(globMs),
  glob_hits: globHits,
  fs_ms: round3(fsMs),
  fs_files: fileCount,
  fs_bytes: bytes,
  shell_ms: round3(shellMs),
  shell_runs: shellRuns,
  startup_ms_median: round3(startupTimes[2]),
  startup_ms_min: round3(startupTimes[0]),
  startup_ms_max: round3(startupTimes[4]),
  peak_rss_kb: peakKb,
};

process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
