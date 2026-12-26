// live_tasks.mjs — the same coding tasks, run through both implementations,
// against the same model, and measured.
//
// This is the only benchmark in the repo that involves a model. It is slow
// (each task is a real agent run), it needs network access, and its results
// depend on a free-tier relay's mood — so it is a separate script rather than
// part of `compare.mjs`. What it answers is the question the microbenchmarks
// cannot: does the port actually finish the same work, and what does it cost?
//
//   node compare/bench/live_tasks.mjs [--tasks fix-bug,add-function] [--repeat 1]
//
// Requirements: `build/native/buddy` (or BUDDY_RATTLE_BIN), `buddy-js/src`, and
// outbound HTTPS to the relay named in compare/runner/model_proxy.mjs.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startModelProxy } from '../runner/model_proxy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MODEL = process.env.BUDDY_LIVE_MODEL || 'nvidia/nemotron-3-ultra-550b';
const TIMEOUT_MS = Number(process.env.BUDDY_LIVE_TIMEOUT_MS || 420000);
const RATTLE_BIN = process.env.BUDDY_RATTLE_BIN || path.join(root, 'build', 'native', 'buddy');
const ORIGINAL_ENTRY = path.join(root, 'buddy-js', 'src', 'index.js');

// ── the tasks ───────────────────────────────────────────────────────────────
// Each task is a prompt, a seed workspace, and an objective check. The check is
// the part that matters: a run that says it fixed the bug but did not is a
// failure, whatever the transcript looks like.
const TASKS = [
  {
    name: 'fix-bug',
    prompt: 'app.js has a bug: add(2, 3) returns -1. Read the file and fix it so add returns the sum. Then say what you changed.',
    seed: { 'app.js': 'export function add(a, b) {\n  return a - b;\n}\n' },
    verify: (dir) => {
      const text = fs.readFileSync(path.join(dir, 'app.js'), 'utf8');
      return /return\s+a\s*\+\s*b\s*;/.test(text) && !/return\s+a\s*-\s*b\s*;/.test(text);
    },
  },
  {
    name: 'add-function',
    prompt: 'math.js exports add only. Add and export a subtract(a, b) function in the same file, following the same style. Do not break add.',
    seed: { 'math.js': 'export function add(a, b) {\n  return a + b;\n}\n' },
    verify: (dir) => {
      const text = fs.readFileSync(path.join(dir, 'math.js'), 'utf8');
      return /export function subtract\s*\(/.test(text) && /export function add\s*\(/.test(text);
    },
  },
  {
    name: 'write-test',
    prompt: 'calc.js exports add and mul. Create calc.test.js using the node:test module and node:assert that tests both functions. Run it with `node --test` and make sure it passes.',
    seed: {
      'calc.js': 'export function add(a, b) {\n  return a + b;\n}\n\nexport function mul(a, b) {\n  return a * b;\n}\n',
      'package.json': '{ "name": "calc", "type": "module", "version": "1.0.0" }\n',
    },
    verify: (dir) => {
      const file = path.join(dir, 'calc.test.js');
      if (!fs.existsSync(file)) return false;
      const text = fs.readFileSync(file, 'utf8');
      return /node:test/.test(text) && /add/.test(text) && /mul/.test(text);
    },
  },
  {
    name: 'rename-symbol',
    prompt: 'The function calc in total.js is badly named. Rename it to computeTotal everywhere it is used in this workspace, including the test file, and keep the tests passing.',
    seed: {
      'total.js': 'export function calc(items) {\n  return items.reduce((sum, n) => sum + n, 0);\n}\n',
      'total.test.js':
        "import test from 'node:test';\nimport assert from 'node:assert';\nimport { calc } from './total.js';\n\ntest('sums', () => {\n  assert.equal(calc([1, 2, 3]), 6);\n});\n",
      'package.json': '{ "name": "total", "type": "module", "version": "1.0.0" }\n',
    },
    verify: (dir) => {
      const source = fs.readFileSync(path.join(dir, 'total.js'), 'utf8');
      const test = fs.readFileSync(path.join(dir, 'total.test.js'), 'utf8');
      return /export function computeTotal\s*\(/.test(source) && !/\bcalc\b/.test(source + test);
    },
  },
];

// ── one run ─────────────────────────────────────────────────────────────────
function runProcess(command, args, { cwd, env }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const cap = (text, chunk) => (text.length < 200000 ? text + chunk : text);
    child.stdout.on('data', (chunk) => {
      stdout = cap(stdout, chunk.toString());
    });
    child.stderr.on('data', (chunk) => {
      stderr = cap(stderr, chunk.toString());
    });
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    }, TIMEOUT_MS);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr, wallMs: Date.now() - started });
    });
  });
}

function seedWorkspace(task) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `buddy-live-${task.name}-`));
  for (const [name, content] of Object.entries(task.seed)) {
    fs.writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

function rattleConfig(proxyUrl) {
  return JSON.stringify(
    {
      gatewayOrder: ['blockrun'],
      gateways: {
        blockrun: { enabled: true, baseUrl: proxyUrl, models: [MODEL], ctxLimit: 128000 },
      },
      agent: { maxSteps: 12, maxTokens: 2048 },
      timeouts: { chatMs: 120000, connectMs: 10000 },
      permissions: { defaultMode: 'allow', allow: ['fs_write(**)', 'fs_replace(**)', 'Bash(npm test)', 'Bash(node --test)'], deny: [] },
    },
    null,
    2,
  );
}

function originalConfig(proxyUrl) {
  return JSON.stringify(
    {
      gatewayOrder: ['blockrun'],
      gateways: { ollama: { enabled: false } },
      providers: { blockrun: { enabled: true, baseUrl: proxyUrl, models: [MODEL] } },
      agent: { maxSteps: 12, maxTokens: 2048 },
      permissions: { defaultMode: 'allow', allow: [], deny: [] },
    },
    null,
    2,
  );
}

async function runSide(side, task, proxy) {
  const dir = seedWorkspace(task);
  fs.writeFileSync(path.join(dir, 'buddy.config.json'), side === 'rattle' ? rattleConfig(proxy.url) : originalConfig(proxy.url));
  const before = proxy.calls.length;
  const env = {
    ...process.env,
    BUDDY_MODEL: MODEL,
    BUDDY_CONFIG: path.join(dir, 'buddy.config.json'),
    BUDDY_DISABLE_GATEWAYS: 'kilo,llm7,pollinations,duckai,ollama',
    BUDDY_DISABLE_PROVIDERS: 'kilo,llm7,pollinations,duckai,ollama',
  };
  const run =
    side === 'rattle'
      ? await runProcess(RATTLE_BIN, ['-p', task.prompt], { cwd: dir, env })
      : await runProcess(process.execPath, [ORIGINAL_ENTRY, '-p', task.prompt, '--yolo'], { cwd: dir, env });
  const calls = proxy.calls.slice(before);
  let verified = false;
  let verifyError = '';
  try {
    verified = task.verify(dir);
  } catch (error) {
    verifyError = String(error.message || error);
  }
  const record = {
    side,
    task: task.name,
    verified,
    verifyError,
    exitCode: run.code,
    signal: run.signal,
    wallMs: run.wallMs,
    calls: calls.length,
    promptTokens: calls.reduce((sum, c) => sum + (c.promptTokens || 0), 0),
    completionTokens: calls.reduce((sum, c) => sum + (c.completionTokens || 0), 0),
    errors: calls.filter((c) => c.status !== 200).length,
    dir,
    transcriptTail: `${run.stdout}\n${run.stderr}`.trim().split('\n').slice(-6).join('\n'),
  };
  fs.rmSync(dir, { recursive: true, force: true });
  return record;
}

// ── main ────────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const pick = (flag) => {
  const index = args.indexOf(flag);
  return index === -1 ? null : args[index + 1];
};
const only = pick('--tasks');
const selected = only ? TASKS.filter((t) => only.split(',').includes(t.name)) : TASKS;

if (!fs.existsSync(RATTLE_BIN)) {
  console.error(`no rattle binary at ${RATTLE_BIN}; set BUDDY_RATTLE_BIN or build it first`);
  process.exit(2);
}

const proxy = await startModelProxy();
console.log(`proxy: ${proxy.url} → upstream, model ${MODEL}, ${selected.length} tasks x 2 implementations\n`);
const records = [];
for (const task of selected) {
  for (const side of ['original', 'rattle']) {
    process.stdout.write(`${task.name.padEnd(14)} ${side.padEnd(9)} … `);
    const record = await runSide(side, task, proxy);
    records.push(record);
    console.log(
      `${record.verified ? 'ok  ' : 'FAIL'} ${String(record.wallMs).padStart(7)}ms ` +
        `${record.calls} calls ${record.promptTokens + record.completionTokens} tok`,
    );
    if (!record.verified && record.transcriptTail) {
      console.log(`  last output:\n${record.transcriptTail.replace(/^/gm, '    ')}`);
    }
  }
}
await proxy.close();

// ── report ──────────────────────────────────────────────────────────────────
const byTask = new Map();
for (const record of records) {
  if (!byTask.has(record.task)) byTask.set(record.task, {});
  byTask.get(record.task)[record.side] = record;
}

let markdown = '\n| task | original | rattle | original s | rattle s | original tok | rattle tok |\n';
markdown += '|---|---|---|---|---|---|---|\n';
for (const [name, pair] of byTask) {
  const o = pair.original;
  const r = pair.rattle;
  markdown += `| ${name} | ${o.verified ? 'pass' : 'fail'} | ${r.verified ? 'pass' : 'fail'} | ${(o.wallMs / 1000).toFixed(1)} | ${(r.wallMs / 1000).toFixed(1)} | ${o.promptTokens + o.completionTokens} | ${r.promptTokens + r.completionTokens} |\n`;
}
const totals = (side) =>
  records
    .filter((r) => r.side === side)
    .reduce((acc, r) => ({ pass: acc.pass + (r.verified ? 1 : 0), tokens: acc.tokens + r.promptTokens + r.completionTokens, calls: acc.calls + r.calls, wall: acc.wall + r.wallMs }), { pass: 0, tokens: 0, calls: 0, wall: 0 });
const o = totals('original');
const r = totals('rattle');
markdown += `| **total** | **${o.pass}/${records.length / 2}** | **${r.pass}/${records.length / 2}** | ${(o.wall / 1000).toFixed(1)} | ${(r.wall / 1000).toFixed(1)} | ${o.tokens} | ${r.tokens} |\n`;

console.log(markdown);
console.log(`model calls: original ${o.calls}, rattle ${r.calls}`);
console.log(`load average: ${os.loadavg().map((v) => v.toFixed(2)).join(' ')}`);

const outFile = path.join(root, 'compare', 'bench', 'live-results.json');
fs.writeFileSync(
  outFile,
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      model: MODEL,
      loadAverage: os.loadavg(),
      records,
      markdown,
    },
    null,
    2,
  ),
);
console.log(`\nwrote ${outFile}`);
process.exit(records.every((record) => record.verified && record.exitCode === 0) ? 0 : 1);
