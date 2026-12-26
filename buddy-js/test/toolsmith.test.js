// P2 — toolsmith stages a user tool; it does not silently enable it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scaffoldUserTool } from '../src/toolsmith.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(__dirname, '..', 'src', 'index.js');

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-toolsmith-'));
}

test('toolsmith: stages by default and never touches .buddy/tools', () => {
  const root = tmpRoot();
  const out = scaffoldUserTool({ root, name: 'hello-world', description: 'says hello' });
  assert.equal(out.installed, false);
  assert.ok(fs.existsSync(path.join(out.dir, 'manifest.json')));
  assert.ok(fs.existsSync(path.join(out.dir, 'index.js')));
  assert.ok(fs.existsSync(path.join(out.dir, 'test.js')));
  assert.ok(!fs.existsSync(path.join(root, '.buddy', 'tools', 'hello-world')), 'staging is not loading');
  const manifest = JSON.parse(fs.readFileSync(path.join(out.dir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.name, 'hello-world');
  assert.equal(manifest.version, 1);
  assert.equal(manifest.safe, false);
});

test('toolsmith: generated tool passes its own test', () => {
  const root = tmpRoot();
  const out = scaffoldUserTool({ root, name: 'echo-box' });
  const r = spawnSync(process.execPath, ['--test', 'test.js'], { cwd: out.dir, encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
});

test('toolsmith: --install is the explicit enable step; --force overwrites', () => {
  const root = tmpRoot();
  const staged = scaffoldUserTool({ root, name: 'enable-me' });
  assert.throws(() => scaffoldUserTool({ root, name: 'enable-me' }), /already exists/);
  const installed = scaffoldUserTool({ root, name: 'enable-me', install: true, force: true });
  assert.equal(installed.installed, true);
  assert.ok(fs.existsSync(path.join(root, '.buddy', 'tools', 'enable-me', 'manifest.json')));
  assert.ok(staged.dir.includes(path.join('.buddy', 'toolsmith')));
});

test('toolsmith CLI: bad names exit 2 with a named rule', () => {
  const root = tmpRoot();
  const r = spawnSync(process.execPath, [CLI, 'toolsmith', 'Bad Name', '--dir', root], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /tool name must match/);
});
