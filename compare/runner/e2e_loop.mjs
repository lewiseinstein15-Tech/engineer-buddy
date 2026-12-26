// e2e_loop.mjs — the whole loop, both implementations, no network.
//
// A scripted model server stands in for the LLM: it answers `fs_read` first,
// then `fs_edit`, then `finish`, which is the smallest complete task the loop
// can do (read → write → stop). Everything else is real: the real agent loop,
// the real tool layer, real files on disk, real permission gates.
//
//   node compare/runner/e2e_loop.mjs build/buddy-rustc
//
// Two scenarios:
//   1. writes allowed  → both implementations must fix the file
//   2. writes denied   → neither may touch it (the port must not be the more
//                        permissive one)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeModel } from './fake_model.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RATTLE = process.argv[2] || path.join(root, 'build', 'buddy-rustc');
const ORIGINAL = path.join(root, 'buddy-js', 'src', 'index.js');
const BUGGY = 'export function add(a, b) {\n  return a - b;\n}\n';
const FIXED = /return\s+a\s*\+\s*b\s*;/;

let passed = 0;
let failed = 0;
const ok = (name, condition, detail = '') => {
  if (condition) {
    passed += 1;
    console.log(`ok   ${name}${detail ? ` (${detail})` : ''}`);
  } else {
    failed += 1;
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
};

for (const [label, file] of [['rattle', RATTLE], ['original', ORIGINAL]]) {
  if (!fs.existsSync(file)) {
    console.error(`missing ${label} at ${file}`);
    process.exit(2);
  }
}

const model = await startFakeModel();

function run(command, args, cwd) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd,
      env: {
        ...process.env,
        BUDDY_DISABLE_GATEWAYS: 'kilo,llm7,pollinations,duckai,ollama',
        BUDDY_DISABLE_PROVIDERS: 'kilo,llm7,pollinations,duckai,ollama',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 60000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

function workspace(mode, base = model.url) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `buddy-e2e-${mode}-`));
  fs.writeFileSync(path.join(dir, 'app.js'), BUGGY);
  // Both shapes in one file: `gateways.blockrun` is what the port reads,
  // `providers.blockrun` is what the original's provider registry reads.
  const shared = {
    gatewayOrder: ['blockrun'],
    gateways: {
      blockrun: { enabled: true, baseUrl: base, models: ['fake-model'] },
      kilo: { enabled: false },
      llm7: { enabled: false },
      pollinations: { enabled: false },
      duckai: { enabled: false },
      ollama: { enabled: false },
    },
    providers: { blockrun: { enabled: true, baseUrl: base, models: ['fake-model'] } },
    agent: { maxSteps: 6, maxTokens: 600 },
    permissions: mode === 'allow' ? { defaultMode: 'allow', allow: [], deny: [] } : { defaultMode: 'ask', allow: [], deny: [] },
  };
  fs.writeFileSync(path.join(dir, 'buddy.config.json'), JSON.stringify(shared, null, 2));
  return dir;
}

const TASK = 'Fix the bug in app.js so add(2, 3) returns 5.';

// ── 1. writes allowed: both must fix the file ───────────────────────────────
for (const [label, command, args] of [
  ['rattle', RATTLE, ['-p', TASK]],
  ['original', process.execPath, [ORIGINAL, '-p', TASK, '--yolo']],
]) {
  const dir = workspace('allow');
  const before = model.calls.length;
  const run1 = await run(command, args, dir);
  const calls = model.calls.slice(before);
  const text = fs.readFileSync(path.join(dir, 'app.js'), 'utf8');
  ok(`${label}: exits 0 with writes allowed`, run1.code === 0, `exit ${run1.code}: ${(run1.stderr || run1.stdout).slice(-200)}`);
  ok(`${label}: file is fixed`, FIXED.test(text), JSON.stringify(text));
  ok(`${label}: model was consulted`, calls.length >= 2, `${calls.length} calls`);
  ok(
    `${label}: every model call got a reply`,
    calls.every((call) => call.reply.length > 0),
    calls.map((call) => call.promptBytes).join('/'),
  );
  fs.rmSync(dir, { recursive: true, force: true });
}

// ── 1b. a prose final is not success: exit is non-zero and text is shown ───
const prose = await startFakeModel({
  policy: (messages) => {
    const text = messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''))).join('\n');
    if (/TOOL OBSERVATION|replaced|wrote/.test(text)) return 'I could not finish';
    return { tool: 'fs_write', args: { path: 'app.js', content: 'export function add(a, b) {\n  return a + b;\n}\n' } };
  },
});
{
  const dir = workspace('allow', prose.url);
  const result = await run(RATTLE, ['-p', TASK], dir);
  const output = `${result.stdout}${result.stderr}`;
  ok('rattle: a prose-only final does not exit 0', result.code !== 0, `exit ${result.code}`);
  ok('rattle: the prose failure is shown', /I could not finish/.test(output), output.slice(-300));
  fs.rmSync(dir, { recursive: true, force: true });
}
await prose.close();

// ── 2. writes denied: neither may touch the file ────────────────────────────
for (const [label, command, args] of [
  ['rattle', RATTLE, ['-p', TASK]],
  ['original', process.execPath, [ORIGINAL, '-p', TASK]],
]) {
  const dir = workspace('ask');
  const run2 = await run(command, args, dir);
  const text = fs.readFileSync(path.join(dir, 'app.js'), 'utf8');
  ok(`${label}: refuses the write without approval`, text === BUGGY, JSON.stringify(text));
  ok(`${label}: says why it did not write`, /approval|approve|yolo|DENIED|denied/i.test(`${run2.stdout}${run2.stderr}`), `exit ${run2.code}`);
  fs.rmSync(dir, { recursive: true, force: true });
}

// ── 2b. The REPL asks before a risky tool and honours the answer ────────────
if (process.argv.includes('--approval')) {
  const dir = workspace('ask');
  fs.writeFileSync(
    path.join(dir, 'buddy.config.json'),
    JSON.stringify(
      {
        gateways: { blockrun: { enabled: true, baseUrl: model.url, models: ['fake-model'] }, kilo: { enabled: false }, llm7: { enabled: false }, pollinations: { enabled: false }, duckai: { enabled: false }, ollama: { enabled: false } },
        providers: { blockrun: { enabled: true, baseUrl: base, models: ['fake-model'] } },
        agent: { maxSteps: 6, maxTokens: 400 },
        permissions: { defaultMode: 'ask', allow: [], deny: [] },
      },
      null,
      2,
    ),
  );
  const child = spawn(RATTLE, [], { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (chunk) => {
    out += chunk;
  });
  child.stderr.on('data', (chunk) => {
    out += chunk;
  });
  child.stdin.write(`${TASK}\ny\n/exit\n`);
  await new Promise((resolve) => {
    const guard = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 30000);
    child.on('close', () => {
      clearTimeout(guard);
      resolve();
    });
  });
  const plain = out.replace(/\x1b\[[0-9;]*m/g, '');
  ok('rattle: the REPL asks before fs_edit', /fs_edit wants to run/.test(plain), plain.slice(-400));
  ok('rattle: "y" lets the edit through', FIXED.test(fs.readFileSync(path.join(dir, 'app.js'), 'utf8')));
  ok('rattle: the read did not ask', !/fs_read wants to run/.test(plain));
  fs.rmSync(dir, { recursive: true, force: true });
}

// ── 3. Ctrl+C stops the port at a step boundary ─────────────────────────────
// The handler only sets a flag; the loop checks it between steps. The model is
// slow enough that the interrupt lands mid-call, which is the realistic case.
if (process.argv.includes('--signals')) {
  const slow = await startFakeModel({ delayMs: 2500, policy: () => ({ tool: 'fs_read', args: { path: 'app.js' } }) });
  const dir = workspace('allow');
  fs.writeFileSync(
    path.join(dir, 'buddy.config.json'),
    JSON.stringify(
      {
        gateways: { blockrun: { enabled: true, baseUrl: slow.url, models: ['fake-model'] }, kilo: { enabled: false }, llm7: { enabled: false }, pollinations: { enabled: false }, duckai: { enabled: false }, ollama: { enabled: false } },
        providers: { blockrun: { enabled: true, baseUrl: slow.url, models: ['fake-model'] } },
        agent: { maxSteps: 12, maxTokens: 400 },
        permissions: { defaultMode: 'allow', allow: [], deny: [] },
      },
      null,
      2,
    ),
  );
  const child = spawn(RATTLE, ['-p', TASK], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (chunk) => {
    out += chunk;
  });
  child.stderr.on('data', (chunk) => {
    out += chunk;
  });
  const started = Date.now();
  setTimeout(() => child.kill('SIGINT'), 1200);
  const code = await new Promise((resolve) => {
    const guard = setTimeout(() => {
      child.kill('SIGKILL');
      resolve('timeout');
    }, 15000);
    child.on('close', (status) => {
      clearTimeout(guard);
      resolve(status);
    });
  });
  const elapsed = Date.now() - started;
  ok('rattle: Ctrl+C ends the run instead of hanging', code !== 'timeout', `${code} after ${elapsed}ms`);
  ok('rattle: the run says it was cancelled', /cancel/i.test(out), out.slice(-200));
  await slow.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

await model.close();
console.log(`\n${passed}/${passed + failed} checks passed`);
process.exit(failed === 0 ? 0 : 1);
