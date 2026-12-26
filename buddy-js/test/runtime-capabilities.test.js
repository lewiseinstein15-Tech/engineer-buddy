// P0.2/P0.3 — the runtime manifest and doctor --json are evidence, not vibes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildRuntimeCapabilities, renderRuntimeManifest } from '../src/capabilities/runtime.js';
import { runSelfAudit, renderSelfAudit } from '../src/selfaudit.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(__dirname, '..', 'src', 'index.js');

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-runtime-'));
}

test('runtime manifest: real tools, roots, date and sandbox backend', async () => {
  const root = tmpRoot();
  const m = await buildRuntimeCapabilities({ root, version: '9.9.9', now: new Date('2026-01-02T03:04:05Z'), timeZone: 'UTC' });
  assert.equal(m.schemaVersion, 1);
  assert.equal(m.version, '9.9.9');
  assert.equal(m.environment.date, '2026-01-02');
  assert.equal(m.workspace.root, path.resolve(root));
  assert.deepEqual(m.workspace.roots[0], { alias: '.', path: path.resolve(root), mode: 'rw' });
  assert.ok(m.tools.some((t) => t.name === 'bash'), 'bash is in the live registry');
  assert.ok(m.tools.some((t) => t.name === 'workspace_add'), 'workspace_add is in the live registry');
  assert.ok(m.tools.some((t) => t.name === 'harness_inspect'), 'harness_inspect is in the live registry');
  assert.ok(m.counts.tools >= 20, `expected a real registry, got ${m.counts.tools}`);
  assert.ok(['off', 'workspace-read', 'workspace-write', 'danger-full-access'].includes(m.sandbox.mode));
  assert.match(renderRuntimeManifest(m), /## Runtime capability manifest/);
  assert.match(renderRuntimeManifest(m), /Tools \(/);
});

test('runtime manifest: curated capabilities command includes the runtime block', () => {
  const root = tmpRoot();
  const r = spawnSync(process.execPath, [CLI, 'capabilities', '--runtime', '--dir', root], { encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 0, r.stderr);
  const body = JSON.parse(r.stdout);
  assert.ok(body.runtime, 'runtime key present');
  assert.ok(body.prompt.includes('Runtime capability manifest'));
  assert.ok(body.runtime.tools.some((t) => t.name === 'bash'));
});

test('self-audit: evidence-backed gaps, no model call', async () => {
  const root = tmpRoot();
  fs.writeFileSync(path.join(root, 'README.md'), '# test\n');
  const report = await runSelfAudit({ root, version: '9.9.9' });
  assert.equal(report.root, path.resolve(root));
  assert.ok(Array.isArray(report.gaps));
  assert.ok(report.summary.gaps === report.gaps.length);
  assert.ok(report.gaps.every((g) => g.severity && g.title && g.evidence && g.fix));
  assert.match(renderSelfAudit(report), /Buddy self-audit/);
});

test('doctor --json: machine-readable gateways, workspace checks and runtime', () => {
  const root = tmpRoot();
  const env = { ...process.env, BUDDY_DISABLE_GATEWAYS: 'kilo,llm7,pollinations,duckai,ollama,blockrun,cloudflare' };
  const r = spawnSync(process.execPath, [CLI, 'doctor', '--json', '--dir', root], { encoding: 'utf8', timeout: 90000, env });
  const body = JSON.parse(r.stdout);
  assert.equal(typeof body.ok, 'boolean');
  assert.ok(Array.isArray(body.gateways));
  assert.ok(Array.isArray(body.workspace));
  assert.ok(body.runtime && body.runtime.tools, 'runtime manifest rides doctor --json');
  assert.equal(body.root, path.resolve(root));
});
