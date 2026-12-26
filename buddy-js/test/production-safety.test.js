import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalScope } from '../src/tools/local.js';
import { expandMentions } from '../src/terminal/mentions.js';
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-prod-'));

test('workspace symlinks cannot redirect read, write, or mentions outside the repo', (t) => {
  const parent = temp(), root = path.join(parent, 'repo'); fs.mkdirSync(root);
  const outside = path.join(parent, 'outside'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'file.txt'), 'private');
  try { fs.symlinkSync(outside, path.join(root, 'link'), 'dir'); } catch (e) { t.skip(`symlinks unavailable: ${e.code}`); return; }
  const scope = new LocalScope(root);
  assert.throws(() => scope.read('link/file.txt'), /escape/);
  assert.throws(() => scope.write('link/new.txt', 'bad'), /escape/);
  assert.equal(fs.existsSync(path.join(outside, 'new.txt')), false);
  assert.equal(expandMentions('@link/file.txt', { root }).attached[0].ok, false);
});

test('symlinks cannot bypass protected paths even inside the repo', (t) => {
  const root = temp(); fs.writeFileSync(path.join(root, '.env'), 'SECRET_CANARY');
  try { fs.symlinkSync('.env', path.join(root, 'innocent.txt')); } catch (e) { t.skip(`symlinks unavailable: ${e.code}`); return; }
  const scope = new LocalScope(root);
  assert.throws(() => scope.read('innocent.txt'), /protected/);
  assert.throws(() => scope.write('innocent.txt', 'overwrite'), /protected/);
  assert.equal(expandMentions('@innocent.txt', { root }).attached[0].ok, false);
  assert.equal(fs.readFileSync(path.join(root, '.env'), 'utf8'), 'SECRET_CANARY');
});

test('search excludes secret files before applying its result cap', () => {
  const root = temp(); fs.writeFileSync(path.join(root, 'secrets.json'), 'needle SECRET_CANARY');
  fs.writeFileSync(path.join(root, 'good.txt'), 'needle PUBLIC');
  const hits = new LocalScope(root).search('needle', { max: 1 });
  assert.equal(hits.length, 1); assert.equal(hits[0].file, 'good.txt'); assert.doesNotMatch(JSON.stringify(hits), /SECRET_CANARY/);
});

test('checkpoint restore rejects a symlink introduced after snapshot', async (t) => {
  const { snapshotPaths, restoreCheckpoint } = await import('../src/agent/checkpoints.js');
  const parent = temp(), root = path.join(parent, 'repo'); fs.mkdirSync(root);
  fs.mkdirSync(path.join(root, 'dir')); fs.writeFileSync(path.join(root, 'dir', 'file'), 'original');
  const manifest = snapshotPaths(root, ['dir/file']);
  const outside = path.join(parent, 'outside'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'file'), 'outside');
  fs.rmSync(path.join(root, 'dir'), { recursive: true });
  try { fs.symlinkSync(outside, path.join(root, 'dir'), 'dir'); } catch (e) { t.skip(`symlinks unavailable: ${e.code}`); return; }
  assert.deepEqual(restoreCheckpoint(root, manifest).lost, ['dir/file']);
  assert.equal(fs.readFileSync(path.join(outside, 'file'), 'utf8'), 'outside');
});

test('web and authenticated HTTP requests never follow redirects automatically', async () => {
  const { buildWebTools } = await import('../src/tools/web.js');
  const { runHttpRequest } = await import('../src/tools/http.js');
  const modes = [];
  const fetchImpl = async (_url, init) => { modes.push(init.redirect); throw new Error('redirect denied'); };
  const tool = buildWebTools({ fetchImpl }).find((x) => x.name === 'web_fetch');
  await tool.run({ url: 'https://example.com/' });
  await runHttpRequest({ url: 'https://example.com/', retries: 0 }, { fetchImpl });
  // web_fetch follows redirects itself so every hop passes blockedHost();
  // the authenticated HTTP tool still refuses them outright.
  assert.deepEqual(modes, ['manual', 'error']);
});
