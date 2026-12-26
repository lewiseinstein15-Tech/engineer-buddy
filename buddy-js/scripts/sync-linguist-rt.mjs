// sync-linguist-rt.mjs — regenerate src/agent/linguist-rt.json from a Linguist checkout.
//
// Usage: node scripts/sync-linguist-rt.mjs [path-to-linguist] [output.json]
//        (or LINGUIST_PATH=... node scripts/sync-linguist-rt.mjs)
//
// Buddy is zero-dependency Node, so it cannot load the Ruby gem at runtime. The
// `.rt` disambiguation rules are therefore copied verbatim from the fork's
// lib/linguist/heuristics.yml into a small JSON table, together with the commit
// they came from. test/language.test.js checks the table against this file's
// provenance and, when LINGUIST_PATH is set, against the fork itself.
//
// The parser is deliberately strict: a rule it cannot read, a rule count that
// disagrees with the number of `language:` entries, a missing commit, a dirty
// checkout (uncommitted rules would be labelled with the last clean commit), or
// a checkout that is not the fork all stop the run instead of writing a partial
// or mislabelled table that would silently drop Rattle syntax. A caller who
// really needs a dirty table can set LINGUIST_ALLOW_DIRTY=1, which records
// `"dirty": true` in the output.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const checkout = path.resolve(process.argv[2] || process.env.LINGUIST_PATH || path.join(root, '..', 'linguist'));
const outFile = path.resolve(process.argv[3] || process.env.LINGUIST_TABLE_OUT || path.join(root, 'src', 'agent', 'linguist-rt.json'));
const heuristics = path.join(checkout, 'lib', 'linguist', 'heuristics.yml');

function fail(message) {
  console.error(`sync-linguist-rt: ${message}`);
  process.exit(1);
}

if (!fs.existsSync(heuristics)) {
  fail(`no heuristics.yml under ${checkout} — pass the Linguist checkout as the first argument or LINGUIST_PATH`);
}

const lines = fs.readFileSync(heuristics, 'utf8').split(/\r?\n/);
const isExtensions = (line) => /^-\s*extensions:\s*\[.*\]\s*$/.test(line);
const start = lines.findIndex((line) => isExtensions(line) && /['"]\.rt['"]/.test(line));
if (start === -1) {
  fail('the .rt block is missing from heuristics.yml — is this the Rattle-enabled fork?');
}
let end = start + 1;
for (; end < lines.length; end++) if (isExtensions(lines[end])) break;

function decodeDouble(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c !== '\\') {
      out += c;
      continue;
    }
    const next = text[++i];
    const simple = { 0: '\0', a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r', e: '\x1b', ' ': ' ', '"': '"', '/': '/', '\\': '\\', N: '\u0085', _: '\u00a0', L: '\u2028', P: '\u2029' };
    if (Object.prototype.hasOwnProperty.call(simple, next)) {
      out += simple[next];
      continue;
    }
    const width = next === 'x' ? 2 : next === 'u' ? 4 : next === 'U' ? 8 : 0;
    if (!width) fail(`unsupported YAML escape \\${next} in a double-quoted pattern`);
    const hex = text.slice(i + 1, i + 1 + width);
    if (hex.length !== width || !/^[0-9a-fA-F]+$/.test(hex)) fail(`bad YAML escape \\${next}${hex}`);
    out += String.fromCodePoint(parseInt(hex, 16));
    i += width;
  }
  return out;
}

function parseQuoted(value, lineNo) {
  if (value[0] === "'") {
    let out = '';
    for (let i = 1; i < value.length; i++) {
      if (value[i] !== "'") {
        out += value[i];
        continue;
      }
      if (value[i + 1] === "'") {
        out += "'";
        i++;
        continue;
      }
      return out;
    }
    fail(`line ${lineNo}: unterminated single-quoted pattern`);
  }
  // Double quoted: find the closing quote that is not escaped, then decode.
  for (let i = 1; i < value.length; i++) {
    if (value[i] === '\\') {
      i++;
      continue;
    }
    if (value[i] === '"') return decodeDouble(value.slice(1, i));
  }
  fail(`line ${lineNo}: unterminated double-quoted pattern`);
}

const rules = [];
let languageCount = 0;
let current = null;

function finishRule() {
  if (!current) return;
  if (current.pattern === undefined) fail(`line ${current.line}: rule "${current.language}" has no pattern`);
  rules.push({ language: current.language, pattern: current.pattern });
  current = null;
}

for (let i = start + 1; i < end; i++) {
  const line = lines[i];
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) continue;
  if (!current && trimmed === 'rules:') continue;

  const language = /^-\s+language:\s*(.*)$/.exec(trimmed);
  if (language) {
    finishRule();
    languageCount++;
    const value = language[1].trim();
    current = { language: value.startsWith("'") || value.startsWith('"') ? parseQuoted(value, i + 1) : value, line: i + 1 };
    continue;
  }
  if (!current) fail(`line ${i + 1}: unexpected content outside a rule: ${trimmed}`);

  const field = /^(pattern|and|negative_pattern|named_pattern|language):\s*(.*)$/.exec(trimmed);
  if (!field) fail(`line ${i + 1}: cannot parse rule field: ${trimmed}`);
  const [, key, raw] = field;
  if (key === 'language') {
    current.language = raw.trim().startsWith("'") || raw.trim().startsWith('"') ? parseQuoted(raw.trim(), i + 1) : raw.trim();
    continue;
  }
  if (key !== 'pattern') {
    fail(`line ${i + 1}: unsupported rule form "${key}" — extend sync-linguist-rt.mjs instead of dropping the rule`);
  }
  if (current.pattern !== undefined) fail(`line ${i + 1}: duplicate pattern in one rule`);

  const value = raw.trim();
  if (/^[|>][+-]?\d*\s*(#.*)?$/.test(value)) {
    const literal = value[0] === '|';
    const strip = value.includes('-');
    const indent = line.length - line.trimStart().length;
    const body = [];
    let blockIndent = -1;
    let j = i + 1;
    for (; j < end; j++) {
      const next = lines[j];
      if (!next.trim()) {
        body.push('');
        continue;
      }
      const nextIndent = next.length - next.trimStart().length;
      if (nextIndent <= indent) break;
      if (blockIndent === -1) blockIndent = nextIndent;
      body.push(next.slice(Math.min(nextIndent, blockIndent)));
    }
    while (body.length && body[body.length - 1] === '') body.pop();
    let text = literal ? body.join('\n') : body.join(' ').replace(/ {2,}/g, ' ');
    if (text && !strip) text += '\n';
    current.pattern = text;
    i = j - 1;
    continue;
  }
  if (value.startsWith("'") || value.startsWith('"')) {
    current.pattern = parseQuoted(value, i + 1);
    continue;
  }
  if (!value) fail(`line ${i + 1}: empty pattern`);
  current.pattern = value;
}
finishRule();

if (languageCount === 0) fail('the .rt block has no rules');
if (rules.length !== languageCount) {
  fail(`parsed ${rules.length} patterns for ${languageCount} rules — refusing to write a partial table`);
}

let commit;
let dirty = false;
try {
  commit = execFileSync('git', ['-C', checkout, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  dirty = execFileSync('git', ['-C', checkout, 'status', '--porcelain'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() !== '';
} catch {
  fail(`cannot determine the source commit: ${checkout} has no git metadata. Clone the fork instead of using a tarball.`);
}
if (!/^[0-9a-f]{40}$/.test(commit)) fail(`git returned an unusable commit for ${checkout}: ${commit}`);
// A dirty checkout would label uncommitted rules with the last clean commit.
// Refuse unless the caller explicitly accepts a marked-as-dirty table.
if (dirty) {
  if (!process.env.LINGUIST_ALLOW_DIRTY) {
    fail(`the checkout has uncommitted changes (${checkout}); commit or stash them, or set LINGUIST_ALLOW_DIRTY=1 to record a table marked dirty`);
  }
  console.error('sync-linguist-rt: WARNING: recording rules from a dirty checkout (LINGUIST_ALLOW_DIRTY=1)');
}

const normalize = (url) => url.trim()
  .replace(/^git@github\.com:/, 'https://github.com/')
  .replace(/^ssh:\/\/git@github\.com\//, 'https://github.com/')
  .replace(/\.git$/, '')
  .replace(/\/+$/, '');

let source = process.env.LINGUIST_SOURCE ? normalize(process.env.LINGUIST_SOURCE) : '';
if (source) {
  if (!/^https?:\/\/\S+$/.test(source)) fail(`LINGUIST_SOURCE must be an http(s) URL, got: ${source}`);
} else {
  let origin = '';
  try {
    origin = normalize(execFileSync('git', ['-C', checkout, 'remote', 'get-url', 'origin'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch {
    origin = '';
  }
  if (origin !== 'https://github.com/lewis-root/linguist') {
    fail(`checkout origin ${origin || '(none)'} is not lewis-root/linguist — set LINGUIST_SOURCE=<url> to record where these rules came from`);
  }
  source = origin;
}

const table = {
  source,
  commit,
  heuristics_file: 'lib/linguist/heuristics.yml',
  consider_bytes: 50 * 1024,
  rules: rules.map((rule) => rule.pattern),
};
if (dirty) table.dirty = true;
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, `${JSON.stringify(table, null, 2)}\n`);
console.log(`wrote ${outFile}: ${rules.length} rules from ${source}@${commit.slice(0, 8)}`);
