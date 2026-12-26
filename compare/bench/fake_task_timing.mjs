// fake_task_timing.mjs — end-to-end task timing against a scripted model.
//
// The live-model run in compare/bench/live_tasks.mjs measures the model as much as the
// implementation. This one removes the model: a local server answers in
// microseconds, so what is left is startup, protocol parsing, tool dispatch,
// file I/O and the loop itself — the parts the implementation owns.
//
//   node compare/bench/fake_task_timing.mjs [runs] [--native path] [--mirror path]
//
// Reports, per implementation: wall time per run (median), model calls, prompt
// bytes and tokens per run, and whether the task actually succeeded.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeModel } from '../runner/fake_model.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const runs = Number(process.argv[2] || 5);

const targets = [
  ['original', process.execPath, [path.join(root, 'buddy-js', 'src', 'index.js')], ['--yolo']],
  ['native (stage 1)', path.join(root, 'build', 'native', 'buddy-stage1'), [], []],
  ['native (stage 4)', path.join(root, 'build', 'native', 'buddy'), [], []],
  ['mirror', path.join(root, 'build', 'buddy-rustc'), [], []],
].filter(([, command]) => fs.existsSync(command));

const BUGGY = 'export function add(a, b) {\n  return a - b;\n}\n';
const TASK = 'Fix the bug in app.js so add(2, 3) returns 5.';

const model = await startFakeModel();

function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-timing-'));
  fs.writeFileSync(path.join(dir, 'app.js'), BUGGY);
  const shared = {
    gatewayOrder: ['blockrun'],
    gateways: { blockrun: { enabled: true, baseUrl: model.url, models: ['fake-model'] } },
    providers: { blockrun: { enabled: true, baseUrl: model.url, models: ['fake-model'] } },
    agent: { maxSteps: 6, maxTokens: 600 },
    permissions: { defaultMode: 'allow', allow: [], deny: [] },
  };
  fs.writeFileSync(path.join(dir, 'buddy.config.json'), JSON.stringify(shared, null, 2));
  return dir;
}

function run(command, args, cwd) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    const child = spawn(command, [...args, '-p', TASK], {
      cwd,
      env: { ...process.env, BUDDY_DISABLE_GATEWAYS: 'kilo,llm7,pollinations,duckai,ollama', BUDDY_DISABLE_PROVIDERS: 'kilo,llm7,pollinations,duckai,ollama' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    const timer = setTimeout(() => child.kill('SIGKILL'), 60000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, ms: Number(process.hrtime.bigint() - started) / 1e6 });
    });
  });
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

const results = [];
for (const [label, command, pre, post] of targets) {
  const times = [];
  let calls = 0;
  let bytes = 0;
  let tokens = 0;
  let ok = 0;
  for (let i = 0; i < runs; i += 1) {
    const dir = workspace();
    const before = model.calls.length;
    const result = await run(command, [...pre, ...post], dir);
    const made = model.calls.slice(before);
    calls += made.length;
    bytes += made.reduce((sum, call) => sum + call.promptBytes, 0);
    tokens += made.reduce((sum, call) => sum + call.promptTokens, 0);
    if (result.code === 0 && /return\s+a\s*\+\s*b\s*;/.test(fs.readFileSync(path.join(dir, 'app.js'), 'utf8'))) ok += 1;
    times.push(result.ms);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  results.push({ label, runs, ok, medianMs: median(times), minMs: Math.min(...times), callsPerRun: calls / runs, promptBytesPerRun: bytes / runs, promptTokensPerRun: tokens / runs });
}

await model.close();

console.log(`\n${runs} runs each, scripted model on loopback, task "${TASK}"\n`);
console.log('| implementation | success | median wall ms | min ms | calls/run | prompt kB/run | prompt tokens/run |');
console.log('|---|---|---|---|---|---|---|');
for (const r of results) {
  console.log(`| ${r.label} | ${r.ok}/${r.runs} | ${r.medianMs.toFixed(0)} | ${r.minMs.toFixed(0)} | ${r.callsPerRun.toFixed(1)} | ${(r.promptBytesPerRun / 1024).toFixed(1)} | ${Math.round(r.promptTokensPerRun)} |`);
}
fs.writeFileSync(path.join(root, 'compare', 'bench', 'fake-task-results.json'), JSON.stringify({ runs, task: TASK, results }, null, 2));
