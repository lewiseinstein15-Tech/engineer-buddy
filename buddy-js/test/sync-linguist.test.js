// sync-linguist.test.js — the rule table generator must read every YAML scalar
// style, refuse partial tables, and never invent provenance.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'scripts', 'sync-linguist-rt.mjs');
const COMMITTED = path.join(root, 'src', 'agent', 'linguist-rt.json');

function makeCheckout(yml, { git = true, origin = 'https://github.com/lewis-root/linguist' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-linguist-'));
  fs.mkdirSync(path.join(dir, 'lib', 'linguist'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'lib', 'linguist', 'heuristics.yml'), yml);
  if (git) {
    const gitRun = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'pipe', encoding: 'utf8' });
    gitRun('init', '-q');
    gitRun('add', '.');
    gitRun('commit', '-qm', 'fixture');
    if (origin !== null) gitRun('remote', 'add', 'origin', origin);
  }
  return dir;
}

function run(checkout, { source = '', env = {} } = {}) {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-table-')), 'linguist-rt.json');
  const result = spawnSync(process.execPath, [script, checkout, out], {
    encoding: 'utf8',
    env: { ...process.env, LINGUIST_SOURCE: source, LINGUIST_PATH: '', ...env },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, out };
}

const HEADER = `disambiguations:
- extensions: ['.rt']
  rules:
`;
const FOOTER = `- extensions: ['.s']
  rules:
  - language: ARM Assembly
    pattern: '^\\\\.arm'
`;

test('sync: single quotes, double quotes and block scalars are all read', () => {
  const yml = `${HEADER}  - language: Rattle
    pattern: '^requires'
  - language: Rattle
    pattern: "^\\\\s*ensures"
  - language: Rattle
    pattern: |-
      ^wolf
      howl
${FOOTER}`;
  const r = run(makeCheckout(yml));
  assert.equal(r.status, 0, r.stderr);
  const table = JSON.parse(fs.readFileSync(r.out, 'utf8'));
  assert.deepEqual(table.rules, ['^requires', '^\\s*ensures', '^wolf\nhowl']);
  assert.match(table.commit, /^[0-9a-f]{40}$/);
  assert.equal(table.source, 'https://github.com/lewis-root/linguist');
  assert.ok(!('dirty' in table), 'a clean checkout must not mark the table dirty');
});

test('sync: a rule without a pattern fails instead of writing a partial table', () => {
  const yml = `${HEADER}  - language: Rattle
${FOOTER}`;
  const r = run(makeCheckout(yml));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /has no pattern/);
});

test('sync: an unsupported rule form fails loudly', () => {
  const yml = `${HEADER}  - language: Rattle
    and:
      - pattern: '^a'
      - pattern: '^b'
${FOOTER}`;
  const r = run(makeCheckout(yml));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unsupported rule form "and"/);
});

test('sync: missing git metadata cannot yield a provenance commit', () => {
  const yml = `${HEADER}  - language: Rattle
    pattern: '^requires'
${FOOTER}`;
  const r = run(makeCheckout(yml, { git: false }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no git metadata/);
});

test('sync: an unexpected origin is refused without LINGUIST_SOURCE', () => {
  const yml = `${HEADER}  - language: Rattle
    pattern: '^requires'
${FOOTER}`;
  const r = run(makeCheckout(yml, { origin: 'https://github.com/github-linguist/linguist' }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not lewis-root\/linguist/);
});

test('sync: LINGUIST_SOURCE records an explicitly chosen origin', () => {
  const yml = `${HEADER}  - language: Rattle
    pattern: '^requires'
${FOOTER}`;
  const r = run(makeCheckout(yml, { origin: 'https://github.com/github-linguist/linguist' }), { source: 'https://github.com/lewis-root/linguist.git' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(fs.readFileSync(r.out, 'utf8')).source, 'https://github.com/lewis-root/linguist');
});

test('sync: regeneration is byte-for-byte deterministic', () => {
  const yml = `${HEADER}  - language: Rattle
    pattern: '^requires'
${FOOTER}`;
  const dir = makeCheckout(yml);
  const first = run(dir);
  const second = run(dir);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(second.status, 0, second.stderr);
  assert.deepEqual(fs.readFileSync(first.out), fs.readFileSync(second.out));
});

test('sync: the checked-in table comes from the fork checkout', { skip: process.env.LINGUIST_PATH ? false : 'set LINGUIST_PATH to a Linguist checkout' }, () => {
  const r = run(process.env.LINGUIST_PATH, { source: 'https://github.com/lewis-root/linguist' });
  assert.equal(r.status, 0, r.stderr);
  const fresh = JSON.parse(fs.readFileSync(r.out, 'utf8'));
  const committed = JSON.parse(fs.readFileSync(COMMITTED, 'utf8'));
  assert.deepEqual(fresh.rules, committed.rules);
});

test('sync: ignored build artifacts do not count as uncommitted changes', () => {
  const dir = makeCheckout(`${HEADER}  - language: Rattle
    pattern: '^requires'
${FOOTER}`);
  const gitRun = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'pipe', encoding: 'utf8' });
  fs.writeFileSync(path.join(dir, '.gitignore'), 'build/\n');
  gitRun('add', '.gitignore');
  gitRun('commit', '-qm', 'ignore the build directory');
  fs.mkdirSync(path.join(dir, 'build'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'build', 'artifact.bin'), 'ignored\n');
  const r = run(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(r.out, 'utf8')).rules, ['^requires']);
});

test('sync: the shipped table is not marked dirty', () => {
  const committed = JSON.parse(fs.readFileSync(COMMITTED, 'utf8'));
  assert.ok(!('dirty' in committed), 'the committed table must come from a clean checkout');
});

const DIRTY_RULES = `disambiguations:
- extensions: ['.rt']
  rules:
  - language: Rattle
    pattern: '^from-dirty'
- extensions: ['.s']
  rules:
  - language: ARM Assembly
    pattern: '^\\.arm'
`;

test('sync: an uncommitted heuristic edit is refused', () => {
  const dir = makeCheckout(`${HEADER}  - language: Rattle
    pattern: '^requires'
${FOOTER}`);
  fs.writeFileSync(path.join(dir, 'lib', 'linguist', 'heuristics.yml'), DIRTY_RULES);
  const r = run(dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /uncommitted changes/);
  assert.ok(!fs.existsSync(r.out), 'no table may be written from a dirty checkout');
});

test('sync: any uncommitted change in the checkout is refused', () => {
  const dir = makeCheckout(`${HEADER}  - language: Rattle
    pattern: '^requires'
${FOOTER}`);
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'unrelated scratch file\n');
  const r = run(dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /uncommitted changes/);
});

test('sync: LINGUIST_ALLOW_DIRTY records a dirty table explicitly', () => {
  const dir = makeCheckout(`${HEADER}  - language: Rattle
    pattern: '^requires'
${FOOTER}`);
  fs.writeFileSync(path.join(dir, 'lib', 'linguist', 'heuristics.yml'), DIRTY_RULES);
  const r = run(dir, { env: { LINGUIST_ALLOW_DIRTY: '1' } });
  assert.equal(r.status, 0, r.stderr);
  const table = JSON.parse(fs.readFileSync(r.out, 'utf8'));
  assert.equal(table.dirty, true);
  assert.deepEqual(table.rules, ['^from-dirty']);
  assert.match(table.commit, /^[0-9a-f]{40}$/);
  assert.match(r.stderr, /WARNING/);
});
