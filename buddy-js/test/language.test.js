// language.test.js — `.rt` identity comes from content, not the extension.
//
// The rules are copied from the Rattle-enabled Linguist fork; when
// LINGUIST_PATH points at a built checkout, the answers are compared with the
// real gem so the copy cannot drift unnoticed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { rattleLanguage, isRattle, rtFenceTag, extOf, RT_TABLE, signatureClauseMatches, RULE_PLAN } from '../src/agent/language.js';
import { expandMentions } from '../src/terminal/mentions.js';
import { extractDefs, findRefsIn } from '../src/agent/symbols.js';
import { extractSymbols } from '../src/agent/repomap.js';

const PROOF = '#[total]\npub fn max(x: u8, y: u8) -> u8\n    ensures { result >= x }\n{ if x > y { x } else { y } }\n';
const CONTRACTS = 'fn clamp(x: i32, lo: i32, hi: i32) -> i32\n    requires lo <= hi\n    ensures result >= lo\n{ x }\n';
const ATTRS = '#![dialect(Rust)]\n\n#[never_panics]\npub fn add(x: u32, y: u32) -> u32 { x + y }\n';
const RUST = 'use std::fmt;\n\npub(crate) struct Options {\n    pub(crate) requires: Vec<String>,\n}\n\npub fn helper() {}\n';
const REACT = '<div class="fiddle">\n  <p>{name}</p>\n</div>\n';
const SCENE = 'C 0,0,-5 0,0,1 70\nsp 0,0,0 1 255,0,0\n';
const SHELL = '#!/bin/sh\nmged -c cube.g\n';

const CASES = [
  { name: 'proof.rt', content: PROOF, want: 'Rattle' },
  { name: 'contracts.rt', content: CONTRACTS, want: 'Rattle' },
  { name: 'attrs.rt', content: ATTRS, want: 'Rattle' },
  { name: 'renamed.rt', content: RUST, want: null },
  { name: 'view.rt', content: REACT, want: null },
  { name: 'scene.rt', content: SCENE, want: null },
  { name: 'script.sh', content: SHELL, want: 'Shell' },
  { name: 'cube.rt', content: SHELL, want: 'Shell' },
];

function tmpRoot(prefix = 'buddy-lang-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('rattle: proof attributes, contract clauses and dialect attributes are Rattle', () => {
  for (const sample of [PROOF, CONTRACTS, ATTRS]) {
    assert.equal(rattleLanguage(sample), 'Rattle');
    assert.equal(isRattle('a.rt', sample), true);
    assert.equal(rtFenceTag(sample), 'rattle');
  }
});

test('rattle: other .rt formats stay unnamed', () => {
  for (const sample of [RUST, REACT, SCENE]) {
    assert.equal(rattleLanguage(sample), null);
    assert.equal(isRattle('a.rt', sample), false);
    assert.equal(rtFenceTag(sample), '');
  }
});

test('rattle: a shell shebang in .rt is Shell, as Linguist reports it', () => {
  assert.equal(rattleLanguage(SHELL), 'Shell');
  assert.equal(isRattle('cube.rt', SHELL), false);
  assert.equal(rtFenceTag(SHELL), 'bash');
});

test('rattle: the .rt rules never touch .rs', () => {
  assert.equal(isRattle('main.rs', PROOF), false);
  assert.deepEqual(extractDefs('main.rs', RUST).map((d) => d.name), ['Options', 'helper']);
  assert.deepEqual(extractDefs('lib.rs', '#[total]\npub fn max() {}\n').map((d) => d.name), ['max'], 'Rust still indexes its own attributes');
});

test('rattle: only the first 50 KB are considered, like Linguist', () => {
  const padded = `${'x'.repeat(RT_TABLE.considerBytes)}#[total]\npub fn late() {}\n`;
  assert.equal(rattleLanguage(padded), null);
  const inside = `${'x'.repeat(RT_TABLE.considerBytes - 20)}#[total]\n`;
  assert.equal(rattleLanguage(inside), 'Rattle');
});

test('rattle: the copied table names its source and commit', () => {
  assert.match(RT_TABLE.source, /lewis-root\/linguist$/);
  assert.match(RT_TABLE.commit, /^[0-9a-f]{40}$/);
  assert.equal(RT_TABLE.rules.length, 9);
  for (const rule of RT_TABLE.rules) assert.doesNotThrow(() => new RegExp(rule, 'm'));
  assert.equal(extOf('dir/A.RT'), 'rt');
  assert.equal(extOf({ toString() { throw new Error('hostile'); } }), '');
});

test('rattle: @mentions tag genuine Rattle only', () => {
  const root = tmpRoot();
  fs.writeFileSync(path.join(root, 'real.rt'), PROOF);
  fs.writeFileSync(path.join(root, 'view.rt'), REACT);
  fs.writeFileSync(path.join(root, 'renamed.rt'), RUST);
  fs.writeFileSync(path.join(root, 'cube.rt'), SHELL);

  assert.match(expandMentions('@real.rt', { root }).block, /````rattle/);
  assert.doesNotMatch(expandMentions('@view.rt', { root }).block, /````\w/);
  assert.doesNotMatch(expandMentions('@renamed.rt', { root }).block, /````\w/);
  assert.match(expandMentions('@cube.rt', { root }).block, /````bash/);
});

test('rattle: the repo map and symbol index gate .rt by content', () => {
  const defs = 'pub fn build(root: &str) -> String {\n}\npub struct Map {}\n';
  assert.deepEqual(extractSymbols('a.rt', `${PROOF}\n${defs}`), ['max', 'build', 'Map']);
  assert.deepEqual(extractSymbols('a.rt', `${RUST}\n${defs}`), []);
  assert.deepEqual(extractDefs('a.rt', `${PROOF}\n${defs}`).map((d) => d.name), ['max', 'build', 'Map']);
  assert.deepEqual(extractDefs('a.rt', RUST), []);
});

test('rattle: find_refs ignores words in non-Rattle .rt files', () => {
  const root = tmpRoot();
  fs.writeFileSync(path.join(root, 'map.rt'), '#[total]\npub fn build() {}\n');
  fs.writeFileSync(path.join(root, 'view.rt'), '<div>{build}</div>\n');
  const { hits } = findRefsIn(['map.rt', 'view.rt'], root, 'build');
  assert.deepEqual(hits.map((h) => h.file), ['map.rt']);
});

test('rattle: answers match the Linguist fork itself', { skip: process.env.LINGUIST_PATH ? false : 'set LINGUIST_PATH to a built linguist checkout' }, () => {
  const script = [
    'require "json"',
    'require "linguist"',
    'cases = JSON.parse(STDIN.read)',
    'puts JSON.generate(cases.map { |c| Linguist::Blob.new(c["name"], c["content"]).language&.name })',
  ].join('; ');
  const out = execFileSync('ruby', ['-I', path.join(process.env.LINGUIST_PATH, 'lib'), '-e', script], {
    input: JSON.stringify(CASES),
    encoding: 'utf8',
  });
  assert.deepEqual(JSON.parse(out), CASES.map((c) => c.want));
  for (const c of CASES) assert.equal(rattleLanguage(c.content), c.want, c.name);
});

test('rattle: the signature scanner answers exactly like the regex it replaces', () => {
  const re = new RegExp(RT_TABLE.rules[8], 'm');
  let seed = 0x9e3779b9;
  const rnd = () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const tokens = ['fn', 'fn ', 'fn(', '(', ')', '()', '->', 'requires', 'ensures', '{', '}', '\n', ' ', 'x', '1', '_', 'requires_', 'xrequires', 'requiresx', '\t', '\r', '#', '[', ']', ',', ':', ';', '->x', 'é'];
  for (let n = 0; n < 50000; n++) {
    let sample = '';
    const parts = 1 + Math.floor(rnd() * 18);
    for (let i = 0; i < parts; i++) sample += tokens[Math.floor(rnd() * tokens.length)];
    assert.equal(signatureClauseMatches(sample), re.test(sample), JSON.stringify(sample));
  }
});

test('rattle: adversarial single-line input no longer backtracks quadratically', () => {
  const timed = (kb) => {
    const sample = 'fn '.repeat(Math.floor((kb * 1024) / 3)).slice(0, RT_TABLE.considerBytes);
    const start = process.hrtime.bigint();
    signatureClauseMatches(sample);
    return Number(process.hrtime.bigint() - start) / 1e6;
  };
  const times = [3, 6, 12, 25, 50].map(timed);
  for (const [i, ms] of times.entries()) assert.ok(ms < 200, `${[3, 6, 12, 25, 50][i]} KB took ${ms}ms`);
  // The old regex grew ~4x per doubling up to ~660 ms at 50 KB. Allow noise,
  // but not a quadratic curve: 50 KB must stay within a small multiple of 12 KB.
  assert.ok(times[4] < times[2] * 20 + 5, `12 KB ${times[2]}ms -> 50 KB ${times[4]}ms looks super-linear`);
});

test('rattle: multibyte content is measured in bytes at the 50 KB boundary', () => {
  // 30,000 'é' are 30,000 characters but 60,000 bytes, so a marker after them is
  // outside the byte window. The Ruby gem slices characters here and would see
  // it; Buddy deliberately keeps the byte window (documented divergence).
  assert.equal(rattleLanguage(`${'é'.repeat(30000)}\n#[total]\n`), null);
  assert.equal(rattleLanguage(`${'é'.repeat(10000)}\n#[total]\n`), 'Rattle');
});

test('rattle: a NUL anywhere in the received text means binary, not Rattle', () => {
  for (const at of [0, 7999, 8000, 60000]) {
    assert.equal(rattleLanguage(`${'a'.repeat(at)}\u0000#[total]\n`), null, `NUL at ${at}`);
  }
  assert.equal(rattleLanguage(`${'\u0000'.repeat(9000)}#[total]`), null);
});

test('rattle: ordinary text and genuine Rattle are unaffected by the binary guard', () => {
  assert.equal(rattleLanguage('#[total]\npub fn f() {}\n'), 'Rattle');
  assert.equal(rattleLanguage('// comment\nfn f(x: i32) -> i32\n    requires x > 0\n{ x }\n'), 'Rattle');
  assert.equal(rattleLanguage('pub fn main() {}\n'), null);
});

test('rattle: a non-shell interpreter shebang outranks the Rattle rules', () => {
  // Known interpreters are non-Rattle for both implementations. An unknown one
  // is the documented L1 divergence: Linguist falls back to heuristics (and
  // would say Rattle here), Buddy keeps the file out of Rattle.
  for (const line of ['#!/usr/bin/env python', '#!/usr/bin/perl', '#!/bin/fish', '#!/usr/bin/env node', '#!/usr/bin/env frobnicate']) {
    assert.equal(rattleLanguage(`${line}\n#[total]\n`), null, line);
  }
});

test('rattle: shell shebang variants, including ash and env -S, are Shell', () => {
  for (const line of ['#!/bin/sh', '#!/bin/bash', '#! /bin/sh', '#!/bin/zsh', '#!/usr/bin/env bash', '#!/usr/bin/env -S bash -e', '#!/bin/ash', '#!/bin/dash']) {
    assert.equal(rattleLanguage(`${line}\necho hi\n`), 'Shell', line);
    assert.equal(rtFenceTag(`${line}\necho hi\n`), 'bash', line);
  }
});

test('rattle: a Rattle attribute at the top is not mistaken for a shebang', () => {
  assert.equal(rattleLanguage('#![dialect(Rust)]\n'), 'Rattle');
  assert.equal(rattleLanguage('#[total]\n'), 'Rattle');
});

test('rattle: the signature rule stays wired to the linear scanner', () => {
  const source = RT_TABLE.rules.find((rule) => rule.includes('requires|ensures') && rule.includes('fn'));
  assert.ok(source, 'the signature rule must be in the generated table');
  const signature = RULE_PLAN.find((rule) => rule.source === source);
  assert.ok(signature, 'every generated rule must appear in the execution plan');
  assert.equal(signature.scanner, true, 'the signature rule must not fall back to the backtracking regex');
});

test('rattle: the public detector stays fast on adversarial single-line input', () => {
  const sample = 'fn '.repeat(17000).slice(0, RT_TABLE.considerBytes);
  const small = 'fn '.repeat(4000).slice(0, 12 * 1024);
  assert.equal(rattleLanguage(sample), null);
  const timed = (input) => {
    // Best of three: a single GC pause on a CI runner must not look quadratic.
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      const start = process.hrtime.bigint();
      rattleLanguage(input);
      best = Math.min(best, Number(process.hrtime.bigint() - start) / 1e6);
    }
    return best;
  };
  rattleLanguage(sample); // warm the JIT so the ratio is stable
  const tSmall = timed(small);
  const tLarge = timed(sample);
  assert.ok(tLarge < 250, `50 KB took ${tLarge}ms through rattleLanguage()`);
  // The scanner is ~4x on these sizes; the regex was ~17x. 8x + 10 keeps the
  // assertion meaningful even on a host much faster than the CI runner.
  assert.ok(
    tLarge < tSmall * 8 + 10,
    `12 KB ${tSmall}ms -> 50 KB ${tLarge}ms looks super-linear through rattleLanguage()`,
  );
});
