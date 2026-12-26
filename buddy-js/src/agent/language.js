// language.js — content-based language identity for `.rt`.
//
// `.rt` is shared by Rattle, React Templates and raytracer scenes, so the
// extension alone cannot name the language. This module applies the same
// disambiguation rules as the Rattle-enabled Linguist fork
// (github.com/lewis-root/linguist), copied into linguist-rt.json by
// scripts/sync-linguist-rt.mjs and pinned there to a commit.
//
// Buddy cannot load the Ruby gem: it is zero-dependency Node with no native
// extensions. The table keeps the fork as the single source of truth and
// test/language.test.js compares this module's answers with the real gem when
// LINGUIST_PATH points at a checkout. Rules run in order and the first match
// wins, exactly as Linguist::Heuristics does; only the first 50 KB are read,
// as in Linguist::Heuristics::HEURISTICS_CONSIDER_BYTES. That window is taken
// in bytes; the gem slices a UTF-8 string by character, so the two can differ
// only for a multibyte file whose marker straddles the limit (tested and
// documented rather than silently papered over).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TABLE = JSON.parse(
  fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'linguist-rt.json'), 'utf8'),
);

/** Provenance of the copied rules (checked by the tests). */
export const RT_TABLE = Object.freeze({
  source: TABLE.source,
  commit: TABLE.commit,
  considerBytes: TABLE.consider_bytes,
  rules: Object.freeze([...TABLE.rules]),
});

const WORD = /[A-Za-z0-9_]/;
const SPACE = /\s/;
const isWord = (ch) => ch !== undefined && WORD.test(ch);
const isSpace = (ch) => ch !== undefined && SPACE.test(ch);

const SHELLS = new Set(['sh', 'bash', 'dash', 'ksh', 'zsh', 'ash', 'mksh', 'pdksh']);

/**
 * Interpreter named by a `#!` line, or null when the data does not start with
 * one. `#![dialect]` is a Rattle attribute, not a shebang, so it never matches.
 * `/usr/bin/env` is unwrapped, including `env -S` and VAR=value assignments.
 */
function shebangInterpreter(data) {
  if (data[0] !== '#' || data[1] !== '!' || data[2] === '[') return null;
  const nl = data.indexOf('\n');
  const line = (nl === -1 ? data : data.slice(0, nl)).trim();
  const parts = line.slice(2).trim().split(/[ \t]+/).filter(Boolean);
  let cmd = parts[0] || '';
  if (/(^|\/)env$/.test(cmd)) {
    let i = 1;
    if (parts[i] === '-S') i++;
    while (parts[i] && /^[A-Za-z_][A-Za-z0-9_]*=/.test(parts[i])) i++;
    cmd = parts[i] || '';
  }
  return cmd.split('/').pop();
}

// Rule 8 of the fork asks: is there a `fn` signature whose clause follows?
//   \bfn\b[^\n]*\)\s*(?:->[^\n{]*)?\b(?:requires|ensures)\b
// As a regex it backtracks quadratically on long single-line input (measured at
// ~660 ms for 50 KB of "fn "). The scanner below answers the same question in
// one left-to-right pass: it remembers the last non-space character, whether a
// `)` on this line came after an `fn`, and whether an `->` has a `)` directly
// before it without a `{` since. test/language.test.js fuzzes it against the
// regex so the two cannot drift apart.
const SIGNATURE_RULE = '\\bfn\\b[^\\n]*\\)\\s*(?:->[^\\n{]*)?\\b(?:requires|ensures)\\b';

/** Linear-time equivalent of the signature-clause rule, exported for its test. */
export function signatureClauseMatches(data) {
  let lineFn = -1;
  let prev = '';
  let prevIdx = -1;
  let prevAfterFn = false;
  let arrowParen = -1;
  for (let i = 0; i < data.length; i++) {
    const c = data[i];
    if (c === '\n') {
      lineFn = -1;
      arrowParen = -1;
    } else if (c === '{') {
      arrowParen = -1;
    }

    if (c === 'r' || c === 'e') {
      const kw = data.startsWith('requires', i) ? 'requires' : data.startsWith('ensures', i) ? 'ensures' : '';
      if (kw && !isWord(data[i - 1]) && !isWord(data[i + kw.length]) && (arrowParen !== -1 || (prev === ')' && prevAfterFn))) {
        return true;
      }
    }

    if (c === 'f' && lineFn === -1 && data.startsWith('fn', i) && !isWord(data[i - 1]) && !isWord(data[i + 2])) {
      lineFn = i;
    }

    if (c === '-' && data[i + 1] === '>' && prev === ')' && prevAfterFn) arrowParen = prevIdx;

    if (!isSpace(c)) {
      prev = c;
      prevIdx = i;
      prevAfterFn = c === ')' && lineFn !== -1 && lineFn < i;
    }
  }
  return false;
}

const SCANNERS = new Map([[SIGNATURE_RULE, signatureClauseMatches]]);

// Linguist compiles these without flags; Ruby anchors ^ at every line, so the
// JS equivalent needs the m flag. Nothing else differs for this rule set.
const RULES = RT_TABLE.rules.map((source) => ({
  source,
  re: new RegExp(source, 'm'),
  fast: SCANNERS.get(source),
}));

// If the fork rewrites the signature rule, stop loudly instead of quietly
// falling back to the quadratic regex or dropping the rule.
for (const pattern of SCANNERS.keys()) {
  if (!RT_TABLE.rules.includes(pattern)) {
    throw new Error(`language.js: scanned rule is no longer in linguist-rt.json: ${pattern}`);
  }
}

/**
 * How each rule is executed. Exposed so the tests can assert that the
 * signature rule stays on the linear scanner: dropping that mapping restores a
 * ~600 ms backtracking path with no visible behaviour change.
 */
export const RULE_PLAN = Object.freeze(RULES.map(({ source, fast }) => Object.freeze({ source, scanner: Boolean(fast) })));

/** Extension of a path, lower-cased, never throwing on hostile values. */
export function extOf(rel) {
  try {
    return path.extname(String(rel || '')).slice(1).toLowerCase();
  } catch {
    return '';
  }
}

/**
 * Language of a `.rt` file's content: "Rattle", "Shell" (shell shebang), or null
 * when the file belongs to another `.rt` format. Mirrors Linguist at
 * RT_TABLE.commit: binary blobs are refused, and a shebang strategy runs before
 * heuristics. Every non-shell interpreter keeps the file out of Rattle here;
 * Linguist only claims the file for interpreters it knows and otherwise falls
 * back to heuristics, so an unknown interpreter (`#!/usr/bin/env frobnicate`)
 * is a documented divergence (Linguist says Rattle, this returns null).
 * Linguist's Blob#binary? scans the whole blob, so this scans the whole string
 * it was handed rather than the first few KB; callers bound that input
 * (mentions 200 KB, repo map and symbols 400 KB) and String#includes is one
 * linear pass. The 50 KB rule window below is a separate limit.
 */
export function rattleLanguage(content) {
  const text = String(content ?? '');
  if (text.includes('\u0000')) return null;
  // The window is 50 KB of bytes, as in the constant's name. Slicing the JS
  // string would count UTF-16 units and read past the limit on non-ASCII files.
  const data = Buffer.byteLength(text, 'utf8') <= RT_TABLE.considerBytes
    ? text
    : Buffer.from(text, 'utf8').subarray(0, RT_TABLE.considerBytes).toString('utf8');
  const interp = shebangInterpreter(data);
  if (interp) return SHELLS.has(interp) ? 'Shell' : null;
  for (const rule of RULES) {
    if (rule.fast ? rule.fast(data) : rule.re.test(data)) return 'Rattle';
  }
  return null;
}

/** True when the file should be treated as Rattle source. */
export function isRattle(rel, content) {
  return extOf(rel) === 'rt' && rattleLanguage(content) === 'Rattle';
}

/** Fence tag for an attached `.rt` file ('' = untagged). */
export function rtFenceTag(content) {
  const language = rattleLanguage(content);
  if (language === 'Rattle') return 'rattle';
  if (language === 'Shell') return 'bash';
  return '';
}
