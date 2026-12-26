// repomap.js — an aider-style repo map, zero dependencies (P1).
//
// Small free models burn 2-4 research steps on fs_list/fs_read just to learn
// what the repo LOOKS like. A compact map — file paths with their top-level
// symbols, ranked by git churn — gives the same orientation in ~2k chars of
// system prompt. This is a HINT, not the tree: files keep moving and the map
// is allowed to be slightly stale within a turn (the tools are the truth).
//
// Ranking borrows aider's idea: files the repo touches most (git churn over
// the last ~300 commits) come first, so the map that survives the char cap is
// biased toward the code that actually changes. No git → alphabetical.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { LocalRepo } from '../tools/repo.js';
import { extOf, rattleLanguage } from './language.js';

const CODE_EXT = new Set([
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'py', 'go', 'rs', 'rt', 'java', 'rb', 'php',
  'c', 'h', 'cpp', 'hpp', 'cs', 'swift', 'kt',
]);

// Rattle files declare `#![dialect(Rust)]`, so their declarations read like
// Rust's. The patterns are shared; the language identity is not — `rt` stays
// its own key, so a map line is never reported as Rust.
const RUST_DIALECT = [
  /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/,
  /^(?:pub\s+)?(?:struct|enum|trait)\s+([A-Za-z_]\w*)/,
];

const SYMBOL_PATTERNS = {
  js: [
    // indent-0 only: module-level symbols. Nested helpers are noise for a map.
    /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/,
    /^(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
    /^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=/,
  ],
  py: [/^(?:async\s+)?def\s+(\w+)/, /^class\s+(\w+)/],
  go: [/^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/],
  rs: RUST_DIALECT,
  rt: RUST_DIALECT,
};
const langOf = (rel, content) => {
  const ext = extOf(rel);
  // `.rt` is also React Templates and raytracer scenes: only content decides.
  if (ext === 'rt') return rattleLanguage(content) === 'Rattle' ? 'rt' : null;
  if (ext === 'ts' || ext === 'tsx' || ext === 'jsx' || ext === 'mjs' || ext === 'cjs') return 'js';
  return SYMBOL_PATTERNS[ext] ? ext : null;
};

/**
 * One-line signature for the map: the declaration without its body, with
 * language keywords trimmed so `export function alpha() {` becomes `alpha()`.
 * Capped because a map line is a hint, not a declaration dump.
 */
function signatureOf(line, name) {
  let sig = String(line ?? '').trim().replace(/\s+/g, ' ');
  sig = sig.replace(/^(?:export\s+|default\s+|async\s+|pub(?:\([^)]*\))?\s+|function\s*\*?\s*|class\s+|struct\s+|enum\s+|trait\s+|interface\s+|def\s+|fn\s+|func\s+|const\s+|let\s+|var\s+)+/, '');
  sig = sig.replace(/;\s*$/, '').trim();
  const open = sig.indexOf('(');
  if (open !== -1) {
    let depth = 0;
    let close = -1;
    for (let i = open; i < sig.length; i++) {
      if (sig[i] === '(') depth++;
      else if (sig[i] === ')' && --depth === 0) { close = i; break; }
    }
    if (close !== -1) {
      let cut = close + 1;
      // Go methods: "(s *Server) Handle()" — keep the receiver AND the call.
      const rest = sig.slice(cut).trimStart();
      if (sig.trimStart().startsWith('(') && /^[A-Za-z_]\w*\s*\(/.test(rest)) {
        const open2 = sig.indexOf('(', cut);
        let d2 = 0;
        for (let i = open2; i < sig.length; i++) {
          if (sig[i] === '(') d2++;
          else if (sig[i] === ')' && --d2 === 0) { cut = i + 1; break; }
        }
      }
      sig = sig.slice(0, cut);
    }
  }
  const assign = sig.match(/^([A-Za-z_$][\w$]*)\s*=\s*(.*)$/);
  if (assign) {
    const rhs = assign[2].trim();
    sig = /^\([^)]*\)$/.test(rhs) ? `${assign[1]}${rhs}` : assign[1];
  }
  if (!sig.endsWith(')')) sig = sig.replace(/\s*\{.*$/, '');
  sig = sig.replace(/:\s*$/, '').trim();
  if (!sig || sig === name || sig.endsWith('(')) return name;
  return sig.length > 80 ? `${sig.slice(0, 79)}…` : sig;
}

/** Top-level symbols with signatures (deduped by name, order preserved). */
export function extractSymbolDetails(rel, content) {
  const lang = langOf(rel, content);
  if (!lang) return [];
  const pats = SYMBOL_PATTERNS[lang];
  const out = [];
  const seen = new Set();
  for (const line of String(content ?? '').split('\n').slice(0, 4000)) {
    for (const re of pats) {
      const m = re.exec(line);
      if (m && !seen.has(m[1])) {
        seen.add(m[1]);
        out.push({ name: m[1], signature: signatureOf(line, m[1]) });
        break;
      }
    }
  }
  return out;
}

/** Top-level symbol names of one file (deduped, order preserved). */
export function extractSymbols(rel, content) {
  return extractSymbolDetails(rel, content).map((s) => s.name);
}

/** Path → commit-count over the recent log (null when git is unavailable). */
export function gitChurnMap(root, { maxCommits = 300, timeoutMs = 5000 } = {}) {
  try {
    const r = spawnSync('git', ['log', `-${maxCommits}`, '--name-only', '--pretty=format:'], {
      cwd: root,
      timeout: timeoutMs,
      maxBuffer: 32 * 1024 * 1024,
      encoding: 'utf8',
    });
    if (r.status !== 0 || !r.stdout) return null;
    const counts = new Map();
    for (const line of r.stdout.split('\n')) {
      const f = line.trim();
      if (!f || !f.includes('.')) continue;
      counts.set(f, (counts.get(f) || 0) + 1);
    }
    return counts.size ? counts : null;
  } catch {
    return null;
  }
}

/** Files ranked aider-style: churn desc, then alphabetical. */
export function rankFiles(files, churn) {
  const churnOf = (f) => (churn?.get(f) || 0);
  return [...files].sort((a, b) => churnOf(b) - churnOf(a) || (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Build the map text.
 * @param files optional file list (tests); default: the LocalRepo walk.
 * @param churn optional Map<path, commits> (tests); default: git log.
 */
export function buildRepoMap(root, { files = null, churn = undefined, maxChars = 2800, maxFiles = 150, symbolsPerFile = 8, references = true } = {}) {
  let list = files;
  if (!list) {
    try {
      const repo = new LocalRepo(root);
      list = repo.listFiles('', { max: 800, maxDepth: 6 }).filter((f) => CODE_EXT.has(path.extname(f).slice(1).toLowerCase()));
    } catch {
      return { text: '', files: 0, symbols: 0, truncated: false };
    }
  }
  const churnMap = churn === undefined ? gitChurnMap(root) : churn;
  const ranked = rankFiles(list.filter((f) => CODE_EXT.has(path.extname(f).slice(1).toLowerCase())), churnMap).slice(0, maxFiles);
  // One read pass feeds both the map and the def→reference counts. A token
  // count minus definition count is a cheap, honest "how often is this name
  // used" signal — regex-based like the rest of the map, not a compiler.
  const contents = new Map();
  const detailsByFile = new Map();
  const tokenCounts = new Map();
  const defCounts = new Map();
  if (references) {
    for (const rel of ranked) {
      let content = '';
      try {
        const abs = path.resolve(root, rel);
        const st = fs.statSync(abs);
        if (!st.isFile() || st.size > 400_000) continue;
        content = fs.readFileSync(abs, 'utf8');
      } catch {
        continue;
      }
      contents.set(rel, content);
      const details = extractSymbolDetails(rel, content);
      detailsByFile.set(rel, details);
      for (const d of details) defCounts.set(d.name, (defCounts.get(d.name) || 0) + 1);
      // A `.rt` file that is not Rattle (React Templates, raytracer scene,
      // renamed Rust) has no symbols and must not lend its words to another
      // language's usage counts.
      if (langOf(rel, content) === null) continue;
      for (const m of content.matchAll(/[A-Za-z_$][\w$]*/g)) tokenCounts.set(m[0], (tokenCounts.get(m[0]) || 0) + 1);
    }
  }
  const usesOf = (name) => Math.max(0, (tokenCounts.get(name) || 0) - (defCounts.get(name) || 0));
  const lines = [];
  let symbols = 0;
  let truncated = false;
  let used = 0;
  for (const rel of ranked) {
    let content = contents.get(rel);
    if (content == null) {
      try {
        const abs = path.resolve(root, rel);
        const st = fs.statSync(abs);
        if (!st.isFile() || st.size > 400_000) continue;
        content = fs.readFileSync(abs, 'utf8');
      } catch {
        continue;
      }
    }
    const details = detailsByFile.get(rel) || extractSymbolDetails(rel, content);
    const syms = (references ? [...details].sort((a, b) => usesOf(b.name) - usesOf(a.name)) : details).slice(0, symbolsPerFile);
    if (!syms.length) continue;
    const line = `${rel}: ${syms.map((s) => `${s.signature}${references && usesOf(s.name) ? `×${usesOf(s.name)}` : ''}`).join(', ')}`;
    if (used + line.length + 1 > maxChars) {
      // A budget too small for even one full line still deserves a hint:
      // show the first file truncated rather than an empty map.
      if (!lines.length && maxChars >= 24) {
        lines.push(`${line.slice(0, maxChars - 1)}…`);
        symbols += syms.length;
      }
      truncated = true;
      break;
    }
    lines.push(line);
    symbols += syms.length;
    used += line.length + 1;
  }
  if (!lines.length) return { text: '', files: 0, symbols: 0, truncated: false };
  const header = `Repo map — ${lines.length} files${churnMap ? ', ranked by git churn' : ''}${truncated ? ' (capped — the most-changed files come first)' : ''}. A hint, not the tree: use fs_list/fs_read/fs_search for the current truth.`;
  const text = [header, ...lines].join('\n');
  return { text, files: lines.length, symbols, truncated };
}

/** Cached provider for the system prompt: rescans at most once per TTL. */
export function createRepoMapProvider(root, { maxChars = 2800, ttlMs = 60_000 } = {}) {
  let cache = null;
  let at = 0;
  const fn = () => {
    if (cache === null || Date.now() - at > ttlMs) {
      cache = buildRepoMap(root, { maxChars });
      at = Date.now();
    }
    return cache.text;
  };
  fn.refresh = () => {
    cache = null;
    at = 0;
  };
  fn.info = () => (cache || buildRepoMap(root, { maxChars }));
  return fn;
}
