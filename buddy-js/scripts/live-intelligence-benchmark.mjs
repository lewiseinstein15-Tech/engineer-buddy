// Small, live-provider comparison. Runs in disposable directories. No generated
// code is executed: repo scoring reads/parses JSON. Uses only local file tools.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { loadConfig } from '../src/config.js';
import { buildRouter } from '../src/brain/index.js';
import { createChat } from '../src/agent/chat.js';
import { LocalScope, buildLocalTools } from '../src/tools/local.js';

const cfg = loadConfig({});
// Use the configured keyless fallback chain; outcomes can vary by provider.
cfg.circuitBreaker = { ...cfg.circuitBreaker, maxRoundTrips: 1 };
cfg.timeouts = { ...cfg.timeouts, chatMs: 15000, httpMs: 8000, firstPayloadMs: 8000 };
cfg.gateways.ollama.enabled = false;
const tasks = [
  { id: 'simple', prompt: 'Respond with the single word HELLO.', check: (out) => /\bHELLO\b/i.test(out.said || '') },
  { id: 'math', prompt: 'Calculate (17 * 6 + 45) / 3. Give the numerical answer and verify the arithmetic.', check: (out) => /\b49\b/.test(out.said || '') },
  { id: 'repository-edit', prompt: 'Inspect the two JSON files service.json and worker.json. Set the enabled property to true in both files, preserving all other properties. Verify the edits by reading both files.', check: (_out, root) => ['service', 'worker'].every((x) => { try { const v = JSON.parse(fs.readFileSync(path.join(root, `${x}.json`), 'utf8')); return v.enabled === true && v.name === x && v.version === 1; } catch { return false; } }) },
];
const results = [];
for (const task of tasks) for (const enabled of [false, true]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-live-eval-'));
  for (const name of ['service', 'worker']) fs.writeFileSync(path.join(root, `${name}.json`), JSON.stringify({ name, version: 1, enabled: false }, null, 2) + '\n');
  const events = []; let out = null, error = null;
  // Only inspect/edit tools, no shell, network or code execution tools.
  const tools = buildLocalTools({ scope: new LocalScope(root) }).filter((x) => ['fs_list', 'fs_read', 'fs_search', 'fs_write', 'fs_replace', 'fs_edit'].includes(x.name));
  const router = buildRouter(cfg);
  const harness = { systemprompt: 'Act carefully; report only actions actually performed.', memory: '', toolGuidance: '', guardrails: '' };
  const chat = createChat({ root, router, tools, harness, maxStepsPerTurn: 7, maxTokens: 800, approval: async () => 'yes', refinement: { enabled, maxPasses: 1 }, onEvent: e => events.push(e) });
  const start = performance.now();
  try { out = await chat.turn(task.prompt); } catch (e) { error = String(e?.message || e).slice(0, 500); }
  const latencyMs = Math.round(performance.now() - start);
  if (!error && out?.error) error = events.filter((e) => e.type === 'error').map((e) => e.text).join('; ').slice(0, 500) || 'turn failed';
  let success = false;
  try { success = task.check(out || {}, root); } catch {}
  const usage = chat.usage();
  results.push({ task: task.id, mode: enabled ? 'review-on' : 'baseline', status: !out?.said && usage.calls === 0 ? 'unavailable' : success ? 'pass' : 'fail', success, completed: Boolean(out?.said), error, latencyMs, calls: usage.calls, tokensIn: usage.tokIn, tokensOut: usage.tokOut, reportedCalls: usage.reportedCalls, estimatedCalls: usage.estimatedCalls, reviewPasses: events.filter(e => e.type === 'refinement').length, toolCalls: events.filter(e => e.type === 'tool').length, toolErrors: events.filter(e => e.type === 'tool' && (e.denied || String(e.observation).startsWith('ERROR'))).length, gateways: usage.byGateway, advisory: out?.advisory || null });
  console.error(`${task.id} ${enabled ? 'review' : 'baseline'}: ${success ? 'PASS' : 'FAIL'} (${latencyMs}ms; ${usage.calls} calls)`);
  fs.rmSync(root, { recursive: true, force: true });
}
const report = { at: new Date().toISOString(), note: 'Single live sample per task and mode; same configured fallback chain, independent runs; successful-call counts omit failed provider attempts. No generated code is executed. Counts do not establish statistical significance.', node: process.version, tasks: results, rssBytes: process.memoryUsage().rss };
const output = process.argv[2];
if (output) fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
