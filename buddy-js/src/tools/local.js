// local.js — Buddy Code's hands: filesystem + shell tools scoped to cwd.
//
// Policy layering (Harness² guardrail discipline):
//   hard block  — non-negotiable, never runs (destructive shell, secret reads)
//   soft gate   — risky tools (writes, bash) go through an approval callback —
//                 v0.64.1: bash gates PER COMMAND (riskyWhen) — reads, tests
//                 and builds run silent; only the destructive shapes ask
//   budget      — per-turn call caps live in agent/chat.js
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { BuddyError, truncate, baseSpawnEnv } from '../util.js';
import { LocalRepo } from './repo.js';
import { isAgentDeniedPath, validateHarnessProposal, applyHarnessProposal, loadHarness } from '../harness/scaffold.js';
import { renderTextDiff, renderDiff, diffLines } from '../terminal/difflib.js';
import { createTestTool } from './testrunner.js';
import { addProjectDir, removeProjectDir, aliasFor, pickAlias, MAX_EXTRA_ROOTS } from './roots.js';
import { createSymbolIndexProvider, searchDefs, formatDef, findRefsIn } from '../agent/symbols.js';
import { buildGitTool } from './gittool.js';
import { buildGitWriteTool } from './gitwrite.js';
import { createLspHub, lspExtFor, formatDiagnostics, sanitizeLspText } from '../agent/lsp.js';
import { snapshotPaths } from '../agent/checkpoints.js';
import { getChatSetting } from '../settings.js';
import { createPerfTool } from './perf.js';
import { createTimetravelTools } from './timetravel.js';
import { createDbTool } from './db.js';
import { createSecretTool } from './secret.js';
import { createSchemaTool } from './schema.js';
import { createBrowserTool } from './browser.js';
import { createInspectImageTool } from './vision.js';
import { createContainersTool } from './containers.js';
import { createCloudTool } from './cloud.js';
import { createFrontierTool } from './frontier.js';
import { createNotebookTools } from './notebook.js';
import { createVoiceTools } from './voice.js';

// ── Edit previews (shown before approval, Claude-Code style) ────────────────

function contentHash(s) {
  return crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');
}

/** Line numbers (1-based) where `find` occurs in `content` (first 8). */
function matchLines(content, find) {
  const lines = [];
  let idx = content.indexOf(find);
  while (idx !== -1 && lines.length < 8) {
    lines.push(content.slice(0, idx).split('\n').length);
    idx = content.indexOf(find, idx + Math.max(find.length, 1));
  }
  return lines;
}

/** Apply an edit list to a string; throws BuddyError on any mismatch (pure). */
function simulateMultiEdit(content, edits) {
  let sim = String(content ?? '');
  const list = Array.isArray(edits) ? edits : [];
  if (!list.length) throw new BuddyError('edits must be a non-empty array', { code: 'BAD_EDITS' });
  list.forEach((ed, i) => {
    const findStr = String(ed?.find ?? '');
    if (!findStr) throw new BuddyError(`edit ${i + 1} is missing "find"`, { code: 'BAD_EDITS' });
    const count = sim.split(findStr).length - 1;
    if (count === 0) throw new BuddyError(`edit ${i + 1} — snippet not found: ${truncate(findStr, 60)}`, { code: 'NO_MATCH' });
    if (count > 1 && !ed?.replace_all) {
      const at = matchLines(sim, findStr).join(', ');
      throw new BuddyError(`edit ${i + 1} matches ${count} times (lines ${at}) — add more context or pass replace_all:true`, { code: 'AMBIGUOUS' });
    }
    sim = ed?.replace_all ? sim.split(findStr).join(String(ed?.replace ?? '')) : sim.replace(findStr, String(ed?.replace ?? ''));
  });
  return sim;
}

function currentContent(scope, rel) {
  // peek, not read — previews must NOT refresh the freshness guard (a
  // bash-modified file would otherwise look fresh again the moment its edit
  // preview rendered, and the stale-file protection would never fire).
  try {
    const r = scope.peek(rel, 60000);
    return r?.content ?? '';
  } catch {
    return ''; // new file or unreadable — empty old side
  }
}

function previewWrite(scope, rel, content) {
  const before = currentContent(scope, rel);
  if (!before) {
    const lines = String(content ?? '').split('\n').slice(0, 10);
    const body = renderDiff(lines.map((s) => ({ t: '+', s })), { maxLines: 10 });
    return `${body}\n  │ ${lines.length > 10 ? '… (new file)' : '(new file)'}`.trimEnd();
  }
  return renderTextDiff(before, content, { maxLines: 16 });
}

function previewReplace(scope, rel, find, replace) {
  const before = currentContent(scope, rel);
  if (!before || !before.includes(String(find))) return null; // preview pointless — run() will error
  return renderTextDiff(String(find), String(replace ?? ''), { maxLines: 16 });
}

function previewMultiEdit(scope, rel, edits) {
  const before = currentContent(scope, rel);
  let after;
  try {
    after = simulateMultiEdit(before, edits);
  } catch {
    return null; // broken plan — run() will produce the precise error
  }
  return renderTextDiff(before, after, { maxLines: 16 });
}

function previewAppend(content) {
  return renderDiff(diffLines('', String(content ?? '')), { maxLines: 10 });
}

// ── Bash policy ──────────────────────────────────────────────────────────────

/** Hard-blocked shell shapes. Returns a reason string, or null when allowed. */
export function blockedBashReason(cmd) {
  if (typeof cmd !== 'string') return 'command must be a string';
  const c = cmd.trim().replace(/\s+/g, ' ');
  if (!c) return 'empty command';
  if (c.length > 500) return 'command too long (>500 chars)';
  // Operators and substitution — one simple command only.
  if (/[|;&`$()<>]/.test(c)) return 'pipes, redirects, chains, and command substitution are not allowed — run one simple command (output and stderr are captured automatically — no 2>&1 or | head needed)';
  // Destructive / privileged.
  if (/(^|\s)(sudo|doas|su)(\s|$)/.test(c)) return 'privilege escalation is not allowed';
  if (/\brm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+)+/.test(c)) return 'rm -r / rm -f is not allowed — ask the user to remove directories';
  if (/\b(mkfs|shutdown|reboot|halt|poweroff|fdisk|dd)\b/.test(c)) return 'destructive system command is not allowed';
  if (/\b(curl|wget|nc|netcat|ssh|scp|ftp|telnet)\b/.test(c)) return 'network commands are not allowed in bash — fetch content through the user instead';
  if (/\b(chmod|chown|ln|mount|umount)\b/.test(c)) return 'permission/link/mount changes are not allowed';
  if (/\beval\b|\bexec\b/.test(c)) return 'eval/exec is not allowed';
  if (/\bgit\s+(push|reset|rebase|merge|clean|filter-branch|checkout\s+--\s+\.|amend)/.test(c)) return 'history- or remote-changing git is not allowed in bash (read-only git: status/diff/log/branch/show; commit/merge/rebase belong to the approval-gated git_write tool)';
  if (/\bgit\s+commit\b/.test(c)) return 'git commit is not allowed in bash — use the git_write tool (op:"commit"), which previews the staged diff and asks the user first';
  if (/^:(\(\)\s*\{.*)?\|/.test(c)) return 'fork bomb pattern is not allowed';
  return null;
}

const GIT_READ_RE = /^git (status|diff|log|branch|show|remote|tag)( .*)?$/;

// ── Bash danger tiers (v0.64.1) ──────────────────────────────────────────────
// The approval gate used to fire on EVERY bash call — which trained the
// operator to rubber-stamp `git status` and `npm test` (the live commit task
// died of a thousand approve round-trips). Now bash declares riskyWhen: the
// gate fires only on the destructive shapes that actually reach execution.
// The worse ones are ALREADY refused by blockedBashReason above (rm -rf,
// dd/mkfs/shutdown, git push/reset/clean, sudo, network, pipes) — asking a
// human to approve a command the shell guard will refuse anyway is a wasted
// round-trip, so they stay off this list. Two tiers remain:
//   DELETE  — rm, rmdir, shred, unlink, del, rd: files and directories vanish
//   DISCARD — git checkout -- <paths>, git restore: uncommitted work destroyed
//             (only `checkout -- .` was already blocked; `-- <path>` still runs)
// `git push` needs no tier here: bash cannot push at all (the guard refuses,
// the teaching routes to git_write, whose gate asks on EVERY mutating op —
// push included). A plain interpreter (`node x.js`) can still do anything —
// this list is a tripwire for the obvious destructive shapes, not a sandbox;
// the sandbox is the sandbox. Static `risky: true` STAYS on the bash tool:
// the why-contract keeps treating every command as a decision and the
// sub-agent filter (subagents.js) keeps wrapping bash. riskyWhen wins at
// the GATE, per call.
const BASH_DANGER = [
  // rm WITHOUT the -r/-f family: those are refused outright by the guard
  // (blockedBashReason), so asking a human for them is approving air. Plain
  // `rm file` still runs and still deletes — that is the tier.
  [/(^|\s)rm(?!\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+)+)(\s|$)/, 'deletes files'],
  [/(^|\s)(rmdir|shred|unlink|del|rd)(\s|$)/, 'deletes files or directories'],
  [/(^|\s)git\s+checkout\s+--(\s|$)/, 'discards uncommitted changes'],
  [/(^|\s)git\s+restore(\s|$)/, 'discards uncommitted changes'],
];

/** Is this bash command one of the destructive shapes that still ask? */
export function isDangerousBash(cmd) {
  const s = String(cmd ?? '').trim().replace(/\s+/g, ' ');
  if (!s) return false;
  return BASH_DANGER.some(([re]) => re.test(s));
}

/** Run one allowlist-checked simple command. Never throws.
 * opts.signal — AbortSignal: kills the child and resolves with interrupted:true.
 * opts.trusted — skip the policy blocklist (ONLY for the user's own `!` shell
 * passthrough, where the human typed the command).
 * opts.sandbox — v0.38.0 §9: { env, prefix } from the sandbox context. env
 * swaps HOME to the empty sandbox dir; prefix (unshare -rn) turns the network
 * off. When prefix is null (non-Linux or userns disabled) the run is still
 * HOME-restricted and the result says so honestly. */
export function runBash(cmd, { cwd = process.cwd(), timeoutMs = 180000, maxOutputChars = 8000, env = {}, signal = null, trusted = false, sandbox = null } = {}) {
  return new Promise((resolve) => {
    const blocked = trusted ? null : blockedBashReason(cmd);
    if (blocked) {
      resolve({ ok: false, code: -1, stdout: '', stderr: `BLOCKED: ${blocked}`, durationMs: 0, timedOut: false, command: cmd, blocked: true });
      return;
    }
    const command = String(cmd).trim().replace(/\s+/g, ' ');
    // Sandbox wraps the SAME one-simple-command shape the blocklist already
    // enforces (no pipes/chains/substitution), so prefixing is safe.
    const spawnCommand = sandbox && sandbox.prefix ? `${sandbox.prefix} ${command}` : command;
    const t0 = Date.now();
    let timedOut = false;
    let child;
    try {
      child = spawn(spawnCommand, {
        cwd,
        shell: true,
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        detached: process.platform !== 'win32', // own process group → we can kill sh AND its children
        env: { ...baseSpawnEnv(), ...env, ...(sandbox ? sandbox.env : {}) },
      });
    } catch (e) {
      resolve({ ok: false, code: -1, stdout: '', stderr: e.message, durationMs: 0, timedOut: false, command });
      return;
    }
    let out = '';
    let err = '';
    const cap = (s, chunk) => (s.length < maxOutputChars ? s + chunk : s);
    child.stdout.on('data', (d) => { out = cap(out, d.toString()); });
    child.stderr.on('data', (d) => { err = cap(err, d.toString()); });
    // Kill the WHOLE process group — `sh -c "sleep 5"` otherwise leaves sleep
    // running and the pipe open long after sh is dead.
    const killTree = () => {
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    };
    // Abort support: a user Ctrl+C kills the running command immediately.
    const onAbort = () => killTree();
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    const killer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, timeoutMs);
    const finish = (code) => {
      clearTimeout(killer);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve({ ok: !timedOut && code === 0, code, stdout: truncate(out, maxOutputChars), stderr: truncate(err, maxOutputChars), durationMs: Date.now() - t0, timedOut, interrupted: Boolean(signal?.aborted), command, ...(sandbox ? { sandboxed: true, netOff: Boolean(sandbox.prefix), sandboxMode: sandbox.mode || null, sandboxFsRestricted: Boolean(sandbox.filesystemRestricted) } : {}) });
    };
    child.on('error', (e) => { clearTimeout(killer); resolve({ ok: false, code: -1, stdout: truncate(out, maxOutputChars), stderr: e.message, durationMs: Date.now() - t0, timedOut, command, ...(sandbox ? { sandboxed: true, netOff: Boolean(sandbox.prefix), sandboxMode: sandbox.mode || null, sandboxFsRestricted: Boolean(sandbox.filesystemRestricted) } : {}) }); });
    child.on('close', finish);
  });
}

// ── Local scope (cwd-rooted file ops) ────────────────────────────────────────

/** Segment-based secret detection: .env, .env.*, *.pem, *.key, *.p12, secrets.*, *credentials*. */
export function isSecretPath(rel) {
  return String(rel)
    .replace(/\\/g, '/')
    .split('/')
    .some((seg) => /^(\.env(\..*)?)$|\.pem$|\.key$|\.p12$|^secrets\.|credentials/i.test(seg));
}

/** Flatten an LSP WorkspaceEdit into [{uri, edits}]. Pure; resource ops are
 *  ignored (rename must not create/delete files behind the user's back). */
export function flattenWorkspaceEdit(edit) {
  const out = [];
  if (edit && typeof edit === 'object' && edit.changes && typeof edit.changes === 'object') {
    for (const [uri, edits] of Object.entries(edit.changes)) {
      if (Array.isArray(edits) && edits.length) out.push({ uri, edits });
    }
  }
  if (Array.isArray(edit?.documentChanges)) {
    for (const change of edit.documentChanges) {
      const uri = change?.textDocument?.uri;
      if (uri && Array.isArray(change.edits) && change.edits.length) out.push({ uri, edits: change.edits });
    }
  }
  return out;
}

/** Apply LSP TextEdits to one file. Positions are 0-based line + UTF-16
 *  character (JavaScript strings use the same units). Pure; invalid ranges
 *  are skipped rather than corrupting the file. */
export function applyTextEdits(content, edits = []) {
  const text = String(content ?? '');
  const lines = text.split('\n');
  const offsetAt = (pos) => {
    const line = Math.max(0, Math.min(Number(pos?.line) || 0, lines.length - 1));
    let offset = 0;
    for (let i = 0; i < line; i++) offset += lines[i].length + 1;
    const ch = Math.max(0, Math.min(Number(pos?.character) || 0, lines[line].length));
    return offset + ch;
  };
  const normalized = [];
  for (const e of edits) {
    if (!e?.range?.start || !e?.range?.end) continue;
    const start = offsetAt(e.range.start);
    const end = offsetAt(e.range.end);
    if (end < start) continue;
    normalized.push({ start, end, text: String(e.newText ?? '') });
  }
  normalized.sort((a, b) => b.start - a.start || b.end - a.end);
  let out = text;
  for (const e of normalized) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

export class LocalScope {
  constructor(root = process.cwd(), extraRoots = []) {
    this.repo = new LocalRepo(root);
    this.root = this.repo.root;
    // Multi-root workspace (v0.26.0): /add-dir registers extra directories
    // under a short ALIAS; every fs tool then addresses their files as
    // "<alias>/relative/path". Main-root paths keep working exactly as before
    // (an alias must not shadow an existing main-root entry — addRoot checks).
    this.extra = new Map(); // alias → LocalRepo
    this._modes = new Map(); // alias → 'rw' | 'ro'
    for (const r of Array.isArray(extraRoots) ? extraRoots : []) {
      try {
        this.addRoot(r?.alias, r?.path, { mode: r?.mode });
      } catch {
        /* a broken configured root degrades to absent — never blocks startup */
      }
    }
    // Freshness guard (v0.10.2): abs path -> sha256 of the content the agent
    // last read or wrote this session. If the file on disk differs when an
    // edit lands, the edit is refused — exactly Claude Code's "file has been
    // modified since read" protection (kills blind re-edits after bash mangled
    // the file, or after a half-applied multi-step edit).
    this._fresh = new Map();
    // Files the agent mutated this session (for /diff session). Main root only;
    // extra roots have their own repos and are out of /diff's scope.
    this.touched = new Set();
  }

  /** Register one extra root under an alias (lowercase [a-z0-9_-], ≤24 chars).
   *  Refuses alias collisions and main-root shadowing (a file or directory
   *  with the same name lives in the main workspace). */
  addRoot(alias, absPath, { mode = 'rw' } = {}) {
    const a = String(alias || '').trim().toLowerCase();
    if (!/^[a-z0-9_-]{1,24}$/.test(a)) throw new BuddyError(`bad alias "${alias}" — use 1-24 chars of [a-z0-9_-]`, { code: 'BAD_ALIAS' });
    if (a === '.' || this.extra.has(a)) throw new BuddyError(`alias "${a}" is already a workspace root`, { code: 'ALIAS_TAKEN' });
    if (fs.existsSync(path.join(this.root, a))) {
      throw new BuddyError(`"${a}" already exists in the main workspace — pick a different alias (/add-dir <path> <alias>)`, { code: 'ALIAS_CLASH' });
    }
    this.extra.set(a, new LocalRepo(absPath));
    this._modes.set(a, mode === 'ro' ? 'ro' : 'rw');
    return a;
  }

  /** Forget one extra root. Returns true when an alias was actually removed. */
  removeRoot(alias) {
    const a = String(alias || '').trim().toLowerCase();
    this._modes.delete(a);
    return this.extra.delete(a);
  }

  /** Access mode for an alias (the main root is always read-write). */
  rootMode(alias) {
    return this._modes.get(String(alias || '').trim().toLowerCase()) || 'rw';
  }

  /** Refuse a write into a read-only mounted root. */
  _assertWritable(rel) {
    const { repo } = this._rootFor(rel);
    if (repo === this.repo) return;
    const alias = [...this.extra.entries()].find(([, r]) => r === repo)?.[0];
    if (alias && this.rootMode(alias) === 'ro') {
      throw new BuddyError(`workspace root "${alias}" is read-only — remove it with /add-dir remove ${alias}, then re-add it read-write if edits are intended`, { code: 'READ_ONLY_ROOT' });
    }
  }

  /** The alias→path table (for /add-dir listing and tool descriptions). */
  rootsInfo() {
    if (!this.extra.size) return '';
    return ` Additional workspace roots (added via /add-dir): ${[...this.extra.entries()].map(([a, r]) => `${a}/ → ${r.root}${this.rootMode(a) === 'ro' ? ' (read-only)' : ''}`).join(', ')}. Address files inside them as "<alias>/relative/path".`;
  }

  /** Split "alias/rest" into its repo + remainder (main root when no alias). */
  _rootFor(rel) {
    const p = String(rel || '');
    const m = p.match(/^([a-z0-9_-]+)(?:\/(.*))?$/s);
    if (m && this.extra.has(m[1])) return { repo: this.extra.get(m[1]), rest: m[2] || '' };
    return { repo: this.repo, rest: p };
  }

  /** Containment-safe resolve across ALL roots (main + every alias). */
  resolveSafe(rel) {
    const { repo, rest } = this._rootFor(rel);
    const abs = path.resolve(repo.root, rest || '.');
    if (abs !== repo.root && !abs.startsWith(repo.root + path.sep)) {
      throw new BuddyError(`path escapes root: ${rel} — only the workspace root${this.extra.size ? ' and mounted extra roots' : ''} are editable. Recover: call workspace_add (read-only for a review), use --add-dir <abs-path> (or /add-dir in the REPL), or add it to .buddy/settings.json permissions.additionalDirectories; do not tell the user to relaunch Buddy`, { code: 'PATH_ESCAPE' });
    }
    // Lexical containment alone follows symlinks outside the workspace.
    repo.resolveSafe(rest || '.');
    let existing = abs;
    while (existing !== repo.root) {
      try { fs.lstatSync(existing); break; } catch (e) {
        if (e.code !== 'ENOENT') throw e;
        existing = path.dirname(existing);
      }
    }
    const realRoot = fs.realpathSync(repo.root);
    const canonical = path.relative(realRoot, fs.realpathSync(existing)).split(path.sep).join('/');
    if (isSecretPath(canonical) || isAgentDeniedPath(canonical)) throw new BuddyError(`path resolves to protected content: ${rel}`, { code: 'DENIED_PATH' });
    return abs;
  }

  /** Resolve a directory inside any mounted root for a tool cwd. */
  resolveCwd(rel = '.') {
    const p = String(rel || '.').trim() || '.';
    this._guard(p);
    const abs = this.resolveSafe(p);
    let st;
    try { st = fs.statSync(abs); } catch { throw new BuddyError(`no such directory: ${p}`, { code: 'NO_DIR' }); }
    if (!st.isDirectory()) throw new BuddyError(`not a directory: ${p}`, { code: 'NOT_DIR' });
    return abs;
  }

  /** Reject protected/secret paths up front (alias remainder checked too —
   *  secrets and policy-denied files stay protected inside extra roots). */
  _guard(rel) {
    const p = String(rel || '');
    if (!p || path.isAbsolute(p) || p.includes('..')) throw new BuddyError(`unsafe path "${p}" — paths must be workspace-relative (no leading /, no ..). For a repo outside this workspace: call workspace_add (read-only for a review), use --add-dir <abs-path> (or /add-dir in the REPL), or add it to .buddy/settings.json permissions.additionalDirectories, then address it as "<alias>/relative/path"`, { code: 'UNSAFE_PATH' });
    const { rest } = this._rootFor(p);
    if (isSecretPath(rest) || isSecretPath(p)) throw new BuddyError(`refusing to touch likely secrets: ${p}`, { code: 'SECRET_PATH' });
    if (isAgentDeniedPath(rest) || isAgentDeniedPath(p)) throw new BuddyError(`path is protected by policy: ${p}`, { code: 'DENIED_PATH' });
    this.resolveSafe(p);
    return p;
  }

  _raw(rel) {
    try {
      const abs = this.resolveSafe(rel);
      const st = fs.statSync(abs);
      if (!st.isFile() || st.size > 2_000_000) return null;
      return fs.readFileSync(abs, 'utf8');
    } catch {
      return null;
    }
  }

  _markFresh(rel) {
    const raw = this._raw(rel);
    if (raw != null) {
      try {
        this._fresh.set(this.resolveSafe(rel), contentHash(raw));
      } catch {
        /* best effort */
      }
    }
  }

  /** Refuse the edit when the file changed outside the agent's hands. */
  _checkFresh(rel) {
    let abs;
    try {
      abs = this.resolveSafe(rel);
    } catch {
      return;
    }
    const known = this._fresh.get(abs);
    if (known === undefined) return; // never read — nothing to compare (normal create path)
    const current = this._raw(rel);
    if (current == null) return; // vanished — replace() reports its own NO_FILE
    if (contentHash(current) !== known) {
      throw new BuddyError(`${rel} changed since you last read it — fs_read it again, then edit (someone or something modified it outside your tools)`, { code: 'STALE_FILE' });
    }
  }

  read(rel, maxChars = 30000) {
    this._guard(rel);
    const { repo, rest } = this._rootFor(rel);
    const r = repo.readFile(rest, maxChars);
    if (!r) throw new BuddyError(`cannot read ${rel} (missing, binary, or too large)`, { code: 'NO_FILE' });
    this._markFresh(rel); // freshness baseline = what the agent just saw
    return r;
  }

  /** Read WITHOUT touching the freshness state (previews, internal checks). */
  peek(rel, maxChars = 30000) {
    this._guard(rel);
    const { repo, rest } = this._rootFor(rel);
    const r = repo.readFile(rest, maxChars);
    if (!r) throw new BuddyError(`cannot read ${rel} (missing, binary, or too large)`, { code: 'NO_FILE' });
    return r;
  }

  list(dir = '', opts = {}) {
    this._guard(dir || '.');
    if (dir) {
      // A missing directory used to return "(empty)" — kilo lost a step to
      // that in the v0.9.6 live test (fs_list tools → (empty)). Errors now.
      let st = null;
      try {
        st = fs.statSync(this.resolveSafe(dir));
      } catch {
        /* handled below */
      }
      if (!st || !st.isDirectory()) throw new BuddyError(`no such directory: ${dir}`, { code: 'NO_DIR' });
    }
    const { repo, rest } = this._rootFor(dir || '.');
    return repo.listFiles(rest, { max: 250, ...opts });
  }

  search(needle, opts = {}) {
    // NOTE: deliberately NO _guard here — the needle is TEXT to find inside
    // files, not a path. "/stats" and "../todo" are legitimate search strings
    // (kilo lost a research step to 'ERROR: unsafe path "/stats"' in the
    // v0.9.4 live test). Only sanity-check that there is something to find.
    const q = String(needle ?? '').trim();
    if (!q) throw new BuddyError('search: needle required', { code: 'BAD_NEEDLE' });
    const max = Math.max(Number(opts?.max) || 15, 1);
    // Multi-root (v0.26.0): main workspace first, then every /add-dir root —
    // hits from extra roots are prefixed "alias/" so the path is directly
    // usable in fs_read/fs_replace.
    const exclude = (file) => isSecretPath(file) || isAgentDeniedPath(file);
    const hits = this.repo.search(q, { ...opts, max, exclude });
    for (const [alias, repo] of this.extra) {
      if (hits.length >= max) break;
      for (const h of repo.search(q, { ...opts, max: max - hits.length, exclude })) {
        hits.push({ ...h, file: `${alias}/${h.file}` });
      }
    }
    return hits;
  }

  /** Glob file matching (path question, not a content search). An "alias/…"
   *  pattern targets that root; a plain pattern covers main + every root. */
  glob(pattern) {
    const p = String(pattern ?? '').trim();
    if (!p) throw new BuddyError('glob: pattern required (e.g. "src/**/*.js")', { code: 'BAD_PATTERN' });
    if (p.includes('..')) throw new BuddyError(`unsafe glob pattern "${p}"`, { code: 'UNSAFE_PATH' });
    const m = p.match(/^([a-z0-9_-]+)\/($|[^/])/);
    if (m && this.extra.has(m[1])) return this.extra.get(m[1]).globFiles(p.slice(m[1].length + 1)).map((f) => `${m[1]}/${f}`);
    const hits = this.repo.globFiles(p);
    for (const [alias, repo] of this.extra) {
      if (hits.length >= 200) break;
      for (const f of repo.globFiles(p)) hits.push(`${alias}/${f}`);
    }
    return hits;
  }

  /** Snapshot a file into .buddy/checkpoints BEFORE the agent mutates it.
   *  Best effort — a checkpoint failure must never block the write.
   *  Extra-root files are skipped: the checkpoint store is main-root scoped. */
  _snap(rel, tool) {
    try {
      if (this._rootFor(rel).repo !== this.repo) return;
      this.touched.add(rel);
      snapshotPaths(this.root, [rel], { tool });
    } catch {
      /* best effort */
    }
  }

  /** Main-root files the agent wrote, replaced or appended this session. */
  touchedFiles() {
    return [...this.touched].sort();
  }

  /** Overwrite or create a file (agent-scoped, policy-checked). */
  write(rel, content) {
    this._guard(rel);
    this._assertWritable(rel);
    const abs = this.resolveSafe(rel);
    fs_mkdir(abs);
    const before = (() => { try { return require_read(abs); } catch { return ''; } })();
    if (before) this._checkFresh(rel); // full rewrite of a file the agent read → staleness applies
    this._snap(rel, 'fs_write');
    fs_write(abs, content);
    this._markFresh(rel);
    return { path: rel, op: before ? 'rewrite' : 'create', bytes: content.length };
  }

  /** Replace an exact unique snippet (or all occurrences with replace_all). */
  replace(rel, find, replace, { replace_all = false } = {}) {
    this._guard(rel);
    this._assertWritable(rel);
    const abs = this.resolveSafe(rel);
    let content;
    try {
      content = fs.readFileSync(abs, 'utf8');
    } catch {
      throw new BuddyError(`replace: file not found: ${rel}`, { code: 'NO_FILE' });
    }
    this._checkFresh(rel);
    const findStr = String(find);
    const count = content.split(findStr).length - 1;
    if (count === 0) throw new BuddyError(`replace: snippet not found in ${rel} — fs_read the file and retry`, { code: 'NO_MATCH' });
    if (count > 1 && !replace_all) {
      const at = matchLines(content, findStr).join(', ');
      throw new BuddyError(`replace: snippet matches ${count} times in ${rel} (lines ${at}) — include more context to make it unique, or pass replace_all:true`, { code: 'AMBIGUOUS' });
    }
    this._snap(rel, 'fs_replace');
    const next = replace_all ? content.split(findStr).join(String(replace)) : content.replace(findStr, String(replace));
    fs.writeFileSync(abs, next, 'utf8');
    this._markFresh(rel);
    return { path: rel, op: 'replace', count: replace_all ? count : 1 };
  }

  /** Batch several edits to ONE file atomically (multi_edit): every edit must
   *  match exactly once (or set replace_all), or NOTHING is written. */
  multiReplace(rel, edits) {
    this._guard(rel);
    this._assertWritable(rel);
    const abs = this.resolveSafe(rel);
    let content;
    try {
      content = fs.readFileSync(abs, 'utf8');
    } catch {
      throw new BuddyError(`multi_edit: file not found: ${rel}`, { code: 'NO_FILE' });
    }
    this._checkFresh(rel);
    let after;
    try {
      after = simulateMultiEdit(content, edits);
    } catch (e) {
      if (e instanceof BuddyError) throw new BuddyError(`multi_edit: ${e.message} — file NOT changed`, { code: e.code });
      throw e;
    }
    this._snap(rel, 'multi_edit');
    fs.writeFileSync(abs, after, 'utf8');
    this._markFresh(rel);
    return { path: rel, op: 'multi_edit', edits: Array.isArray(edits) ? edits.length : 0, bytes: after.length };
  }

  append(rel, content) {
    this._guard(rel);
    this._assertWritable(rel);
    const abs = this.resolveSafe(rel);
    fs_mkdir(abs);
    let before = '';
    try { before = require_read(abs); } catch { /* new */ }
    if (before) this._checkFresh(rel);
    this._snap(rel, 'fs_append');
    fs.writeFileSync(abs, (before && !before.endsWith('\n') ? before + '\n' : before) + String(content), 'utf8');
    this._markFresh(rel);
    return { path: rel, op: before ? 'append' : 'create' };
  }
}

// tiny fs helpers kept inline to mirror LocalRepo style
function fs_mkdir(abs) { fs.mkdirSync(path.dirname(abs), { recursive: true }); }
function require_read(abs) { return fs.readFileSync(abs, 'utf8'); }
function fs_write(abs, content) { fs.writeFileSync(abs, String(content), 'utf8'); }

// ── Tool definitions for the chat loop ───────────────────────────────────────

function fmtResult(r) {
  // [sandbox] tag only when the sandbox actually bound — plain runs stay
  // byte-identical to the pre-sandbox output.
  const tag = r.sandboxed
    ? (r.netOff
      ? ` [sandbox: ${r.sandboxMode || 'on'} · net off · ${r.sandboxFsRestricted ? 'fs confined' : 'home restricted'}]`
      : ` [sandbox: ${r.sandboxMode || 'on'} · home only]`)
    : '';
  if (r.ok) return `exit 0 (${(r.durationMs / 1000).toFixed(1)}s)${tag}\n${r.stdout || '(no stdout)'}${r.stderr ? `\n[stderr]\n${r.stderr}` : ''}`;
  return `exit ${r.code}${r.timedOut ? ' (TIMED OUT)' : ''} in ${(r.durationMs / 1000).toFixed(1)}s${tag}\n${r.stdout ? `[stdout]\n${r.stdout}\n` : ''}${r.stderr ? `[stderr]\n${r.stderr}` : ''}`;
}

/**
 * Build the local tool set.
 * @returns tools with {name, description, args, run, risky?, render?}
 */
/** A read-only inventory of Buddy's own capabilities. The model can see which
 *  tools exist, what they cost, what is mounted, and what it has already
 *  learned — without guessing or asking the user to describe the harness. */
export function buildHarnessInspectTool({ scope, tools = [], skills = [], sandbox = null, lsp = null } = {}) {
  return {
    name: 'harness_inspect',
    description: 'Inspect your own harness: registered tools (name + risk), skills, mounted workspace roots, sandbox/LSP state, harness files and carried lessons. Read-only; use it before saying a capability is missing.',
    args: '{}',
    render: () => 'harness_inspect',
    run: async () => {
      const lines = [];
      lines.push(`Workspace: ${scope.root}`);
      lines.push(`Sandbox: ${sandbox?.mode || (sandbox?.enabled ? 'workspace-write' : 'off')} (${sandbox?.backend || 'none'})`);
      lines.push(`LSP: ${lsp?.on ? 'on' : 'off'}`);
      const allTools = tools.some((t) => t.name === 'harness_inspect')
        ? tools
        : [...tools, { name: 'harness_inspect', description: 'this inventory (read-only)' }];
      lines.push(`Tools (${allTools.length}):`);
      for (const t of allTools) {
        const flags = [t.risky ? 'risky' : null, t.riskyWhen ? 'gated' : null].filter(Boolean).join(',');
        lines.push(`- ${t.name}${flags ? ` [${flags}]` : ''}: ${truncate(String(t.description || '').replace(/\s+/g, ' '), 120)}`);
      }
      lines.push(`Skills (${skills.length}): ${skills.map((s) => s.name).join(', ') || '(none)'}`);
      const roots = [`- . → ${scope.root} (rw)`];
      for (const [a, r] of scope.extra) roots.push(`- ${a}/ → ${r.root} (${scope.rootMode(a)})`);
      lines.push('Workspace roots:', ...roots);
      const harnessDir = path.join(scope.root, '.buddy', 'harness');
      const files = [];
      try {
        for (const f of fs.readdirSync(harnessDir)) {
          if (!f.endsWith('.md')) continue;
          try { files.push(`${f} (${fs.statSync(path.join(harnessDir, f)).size}b)`); } catch { /* unreadable */ }
        }
      } catch { /* no harness yet */ }
      lines.push(`Harness files: ${files.join(', ') || '(none yet)'}`);
      let lessons = 0;
      try {
        lessons = (fs.readFileSync(path.join(harnessDir, 'EXPERIENCE.md'), 'utf8').match(/^- lesson:/gm) || []).length;
      } catch { /* no experience file */ }
      lines.push(`Carried lessons: ${lessons}`);
      lines.push('Gap protocol: if a capability is genuinely missing, say exactly what tool would close it and why — then use harness_propose (or /learn after the task) instead of pretending the capability exists.');
      return lines.join('\n');
    },
  };
}

export function buildLocalTools({ scope, bashTimeoutMs = 180000, todoState = { latest: null }, symbolIndex = null, lspEnabled = true, lspServers = null, sandbox = null } = {}) {
  const testTool = createTestTool({ root: scope.root, sandbox, scope });
  const gitTool = buildGitTool({ root: scope.root, scope });
  const gitWriteTool = buildGitWriteTool({ root: scope.root, scope });
  // Symbol index (v0.16.0) — lazy provider, shared TTL cache; read-only.
  const syms = symbolIndex || createSymbolIndexProvider(scope.root);
  // LSP hub (v0.17.0, default-on; the chat.lsp knob became REAL in
  // v0.62.0) — lazy per-language connections to the repo's own language
  // servers; diagnostics ride along on every edit (best-effort).
  // lspServers (v0.62.0): validated chat.lsp.servers overrides — replace a
  // default command or add an extension; junk entries are refused upstream
  // and never reach this door.
  const lsp = lspEnabled ? createLspHub(scope.root, { servers: lspServers }) : null;
  const lspHubs = new Map([[scope.root, lsp]]);
  const lspFor = (rootArg) => {
    if (!rootArg) return lsp;
    const root = scope.resolveCwd(String(rootArg));
    if (!lspHubs.has(root)) lspHubs.set(root, createLspHub(root, { servers: lspServers }));
    return lspHubs.get(root);
  };
  const lspRel = (rootArg, rel) => {
    if (!rootArg) return rel;
    const prefix = String(rootArg).replace(/\/+$/, '');
    return rel === prefix ? '.' : rel.startsWith(`${prefix}/`) ? rel.slice(prefix.length + 1) : rel;
  };
  const DIAG_OFF = () => Promise.resolve('');
  // Auto-format after edit (v0.23.0): chat.autoFormat in .buddy/settings.json
  // maps file extensions to formatter commands, e.g.
  //   { ".js": "prettier --write", ".py": "black -q" }
  // Runs after every successful edit; best-effort — a missing formatter
  // surfaces as a note in the observation, never a failure.
  let autoFmtMap = null;
  try { autoFmtMap = getChatSetting(scope.root, 'autoFormat', null); } catch { /* settings unreadable */ }
  const autoFormatFile = (rel) => {
    if (!autoFmtMap || typeof autoFmtMap !== 'object') return '';
    const cmd = autoFmtMap[path.extname(String(rel))];
    if (typeof cmd !== 'string' || !cmd.trim()) return '';
    const parts = cmd.trim().split(/\s+/);
    try {
      const r = spawnSync(parts[0], [...parts.slice(1), path.resolve(scope.root, String(rel))], { cwd: scope.root, timeout: 15000, encoding: 'utf8' });
      if (r.error) return `\n[fmt] ${cmd}: ${truncate(r.error.message, 160)} (formatter not installed?)`;
      return r.status === 0 ? `\n[fmt] ${cmd} ok` : `\n[fmt] ${cmd} exited ${r.status}: ${truncate(String(r.stderr || '').trim(), 200)}`;
    } catch (e) {
      return `\n[fmt] failed: ${truncate(e.message, 160)}`;
    }
  };
  const postEditNotes = lsp
    ? async (rel) => {
        try {
          if (!rel) return '';
          const fmt = autoFormatFile(rel);
          if (!lsp.extFor(rel)) return fmt;
          const out = await lsp.diagnosticsFor(String(rel), { waitMs: 900 });
          if (!out.length) return fmt;
          const errs = out.filter((d) => d.severity === 1).length;
          return `${fmt}\n[LSP] ${out.length} diagnostic${out.length === 1 ? '' : 's'}${errs ? ` — ${errs} ERROR${errs === 1 ? '' : 'S'}` : ''}:\n${formatDiagnostics(out, String(rel), { maxItems: 8 })}`;
        } catch {
          return ''; // LSP is a bonus — never blocks the edit
        }
      }
    : (rel) => {
        try { return Promise.resolve(rel ? autoFormatFile(rel) : ''); } catch { return Promise.resolve(''); }
      };
  // Opt-in before-apply type gate (v0.78.0): chat.typeCheckEdits true asks
  // the language server about the PROPOSED text and refuses a full write that
  // introduces a new severity-1 error. Best effort by design — no server means
  // no gate, never a blocked edit.
  let typeCheckEdits = false;
  try { typeCheckEdits = getChatSetting(scope.root, 'typeCheckEdits', false) === true; } catch { /* settings unreadable */ }
  const typeCheckContent = async (rel, next) => {
    if (!typeCheckEdits || !lsp?.extFor(rel)) return '';
    try {
      const items = await lsp.diagnosticsForContent(String(rel), String(next), { waitMs: 900 });
      const errors = (items || []).filter((d) => d?.severity === 1);
      if (!errors.length) return '';
      return `ERROR: type-check refused the write — the proposed ${rel} has ${errors.length} error${errors.length === 1 ? '' : 's'}:\n${formatDiagnostics(errors, String(rel), { maxItems: 5 })}\nFix the proposed content or set chat.typeCheckEdits false.`;
    } catch {
      return '';
    }
  };
  // The lsp_* tools are REGISTERED ONLY WHEN THE HUB EXISTS (v0.62.0):
  // chat.lsp: false removes them from the registry entirely — a removed
  // tool can never be called, so the model is never teased with a door
  // that only ever answers 'ERROR: LSP disabled'. The in-run `if (!lsp)`
  // checks stay as belt-and-braces defenses, never the kill-switch.
  const lspToolDefs = lsp
    ? [
    {
      name: 'lsp_diagnostics',
      description:
        'Ask the language server for errors/warnings in a file (ts/js via typescript-language-server, python via pylsp, go via gopls — only when installed). Zero-dep Buddy spawns the repo server on first use.',
      args: '{"path":"src/index.js","root":"other"}',
      render: (a) => `lsp_diagnostics ${a?.path}${a?.root ? ` @${a.root}` : ''}`,
      run: async (args = {}) => {
        let p;
        try { p = args?.path; } catch { return 'ERROR: unreadable args — path must be a plain string'; }
        if (!p) return 'ERROR: path required';
        let ps;
        try { ps = String(p); } catch { return 'ERROR: unreadable path — must be a plain string'; }
        let hub;
        try { hub = lspFor(args?.root); } catch (e) { return `ERROR: ${e.message}`; }
        if (!hub) return 'ERROR: LSP disabled (chat.lsp: false)';
        if (!hub.extFor(ps)) return `ERROR: no language server support for ${ps} (supported: js/jsx/ts/tsx/py/go + chat.lsp.servers overrides)`;
        const items = await hub.diagnosticsFor(lspRel(args?.root, ps), { waitMs: 2500 });
        if (!items.length) return `no diagnostics for ${ps} — clean as far as the language server sees`;
        return `${items.length} diagnostic${items.length === 1 ? '' : 's'} for ${ps}:\n${formatDiagnostics(items, ps, { maxItems: 12 })}`;
      },
    },
    {
      name: 'lsp_goto_def',
      description: 'Compiler-grade go-to-definition via the language server (precise — unlike the regex go_to_def). Position is 1-based line/column in the file.',
      args: '{"path":"src/app.js","line":12,"column":20,"root":"other"}',
      render: (a) => `lsp_goto_def ${a?.path}:${a?.line}${a?.root ? ` @${a.root}` : ''}`,
      run: async (args = {}) => {
        let p, line, column = 1;
        try {
          p = args?.path;
          line = args?.line;
          column = args?.column ?? 1;
        } catch { return 'ERROR: unreadable args — path/line/column must be plain values'; }
        if (!p || line == null) return 'ERROR: path and line required';
        let ps;
        try { ps = String(p); } catch { return 'ERROR: unreadable path — must be a plain string'; }
        let hub;
        try { hub = lspFor(args?.root); } catch (e) { return `ERROR: ${e.message}`; }
        if (!hub) return 'ERROR: LSP disabled (chat.lsp: false)';
        if (!hub.extFor(ps)) return `ERROR: no language server support for ${ps} (add one via chat.lsp.servers)`;
        try {
          const res = await hub.definition(lspRel(args?.root, ps), Number(line) - 1, Math.max(Number(column) - 1, 0));
          const locs = Array.isArray(res) ? res : res ? [res] : [];
          if (!locs.length) return `(language server found no definition at ${p}:${line})`;
          return locs.map((l) => `${(l.uri || '').replace('file://', '')}:${(l.range?.start?.line ?? 0) + 1}:${(l.range?.start?.character ?? 0) + 1}`).join('\n');
        } catch (e) {
          return `ERROR: ${e?.message || e}`;
        }
      },
    },
    {
      name: 'lsp_refs',
      description: 'Compiler-grade find-references via the language server (type-aware — sees renames, not just names). Position is 1-based line/column.',
      args: '{"path":"src/app.js","line":12,"column":20,"root":"other"}',
      render: (a) => `lsp_refs ${a?.path}:${a?.line}${a?.root ? ` @${a.root}` : ''}`,
      run: async (args = {}) => {
        let p, line, column = 1;
        try {
          p = args?.path;
          line = args?.line;
          column = args?.column ?? 1;
        } catch { return 'ERROR: unreadable args — path/line/column must be plain values'; }
        if (!p || line == null) return 'ERROR: path and line required';
        let ps;
        try { ps = String(p); } catch { return 'ERROR: unreadable path — must be a plain string'; }
        let hub;
        try { hub = lspFor(args?.root); } catch (e) { return `ERROR: ${e.message}`; }
        if (!hub) return 'ERROR: LSP disabled (chat.lsp: false)';
        if (!hub.extFor(ps)) return `ERROR: no language server support for ${ps} (add one via chat.lsp.servers)`;
        try {
          const res = await hub.references(lspRel(args?.root, ps), Number(line) - 1, Math.max(Number(column) - 1, 0), { includeDecl: false });
          if (!res?.length) return '(no references found by the language server)';
          return `${res.length} reference${res.length === 1 ? '' : 's'}:\n${res.slice(0, 40).map((l) => `${(l.uri || '').replace('file://', '')}:${(l.range?.start?.line ?? 0) + 1}:${(l.range?.start?.character ?? 0) + 1}`).join('\n')}${res.length > 40 ? `\n… +${res.length - 40} more` : ''}`;
        } catch (e) {
          return `ERROR: ${e?.message || e}`;
        }
      },
    },
    {
      name: 'lsp_complete',
      description: 'Compiler-grade completions at a position via the language server. Returns labels with kind/detail, capped. Position is 1-based line/column.',
      args: '{"path":"src/app.js","line":12,"column":20,"root":"other"}',
      render: (a) => `lsp_complete ${a?.path}:${a?.line}${a?.root ? ` @${a.root}` : ''}`,
      run: async (args = {}) => {
        let p, line, column = 1;
        try { p = args?.path; line = args?.line; column = args?.column ?? 1; } catch { return 'ERROR: unreadable args — path/line/column must be plain values'; }
        if (!p || line == null) return 'ERROR: path and line required';
        let ps;
        try { ps = String(p); } catch { return 'ERROR: unreadable path — must be a plain string'; }
        let hub;
        try { hub = lspFor(args?.root); } catch (e) { return `ERROR: ${e.message}`; }
        if (!hub) return 'ERROR: LSP disabled (chat.lsp: false)';
        if (!hub.extFor(ps)) return `ERROR: no language server support for ${ps} (add one via chat.lsp.servers)`;
        try {
          const res = await hub.completion(lspRel(args?.root, ps), Number(line) - 1, Math.max(Number(column) - 1, 0));
          const items = Array.isArray(res) ? res : res?.items || [];
          if (!items.length) return `(no completions at ${p}:${line}:${column})`;
          const kinds = ['', 'text', 'method', 'function', 'constructor', 'field', 'variable', 'class', 'interface', 'module', 'property', 'unit', 'value', 'enum', 'keyword', 'snippet', 'color', 'file', 'reference', 'folder', 'enumMember', 'constant', 'struct', 'event', 'operator', 'typeParameter'];
          const rows = items.slice(0, 30).map((it) => {
            const label = truncate(sanitizeLspText(String(it?.label || '')), 80);
            const kind = kinds[Number(it?.kind)] || '';
            const detail = it?.detail ? ` — ${truncate(sanitizeLspText(String(it.detail)), 100)}` : '';
            return `  ${label}${kind ? ` (${kind})` : ''}${detail}`;
          });
          return `${items.length} completion${items.length === 1 ? '' : 's'} at ${p}:${line}:${column}:\n${rows.join('\n')}${items.length > 30 ? `\n  … +${items.length - 30} more` : ''}`;
        } catch (e) {
          return `ERROR: ${e?.message || e}`;
        }
      },
    },
    {
      name: 'lsp_rename',
      description: 'Compiler-grade rename via the language server. Default is a PREVIEW of the workspace edit; set "apply":true to write it through the normal checkpointed file writer. Position is 1-based line/column.',
      args: '{"path":"src/app.js","line":12,"column":20,"new_name":"newName","apply":false,"root":"other"}',
      riskyWhen: (a) => a?.apply === true,
      render: (a) => `lsp_rename ${a?.path}:${a?.line} → ${a?.new_name}${a?.apply ? ' (apply)' : ' (preview)'}`,
      run: async (args = {}) => {
        let p, line, column = 1, newName;
        try { p = args?.path; line = args?.line; column = args?.column ?? 1; newName = args?.new_name; } catch { return 'ERROR: unreadable args — path/line/column/new_name must be plain values'; }
        if (!p || line == null || !newName) return 'ERROR: path, line and new_name required';
        let ps;
        let nn;
        try { ps = String(p); nn = String(newName); } catch { return 'ERROR: unreadable path/name — must be plain strings'; }
        if (!/^[A-Za-z_$][\w$]*$/.test(nn)) return `ERROR: new_name "${truncate(nn, 40)}" is not a plain identifier`;
        let hub;
        try { hub = lspFor(args?.root); } catch (e) { return `ERROR: ${e.message}`; }
        if (!hub) return 'ERROR: LSP disabled (chat.lsp: false)';
        if (!hub.extFor(ps)) return `ERROR: no language server support for ${ps} (add one via chat.lsp.servers)`;
        try {
          const edit = await hub.rename(lspRel(args?.root, ps), Number(line) - 1, Math.max(Number(column) - 1, 0), nn);
          const files = flattenWorkspaceEdit(edit);
          if (!files.length) return `(language server found no rename edits at ${p}:${line})`;
          const count = files.reduce((n, f) => n + f.edits.length, 0);
          const preview = files.map((f) => {
            const rel = (() => { try { return path.relative(scope.root, fileURLToPath(f.uri)); } catch { return f.uri; } })();
            return `  ${rel}: ${f.edits.length} edit${f.edits.length === 1 ? '' : 's'}`;
          }).join('\n');
          if (args?.apply !== true) return `rename "${nn}" — ${count} edit${count === 1 ? '' : 's'} in ${files.length} file${files.length === 1 ? '' : 's'} (preview; set "apply":true to write):\n${preview}`;
          let written = 0;
          const notes = [];
          for (const f of files) {
            let abs;
            try { abs = fileURLToPath(f.uri); } catch { notes.push(`skipped non-file URI ${truncate(String(f.uri), 80)}`); continue; }
            const rel = path.relative(scope.root, abs);
            if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) { notes.push(`skipped outside main root: ${truncate(abs, 80)}`); continue; }
            const read = scope.read(rel, 5_000_000);
            if (read?.truncated) { notes.push(`skipped ${rel}: larger than the 5MB rename cap`); continue; }
            const before = read?.content ?? '';
            const after = applyTextEdits(before, f.edits);
            if (after !== before) { scope.write(rel, after); written += 1; }
            const note = await postEditNotes(rel);
            if (note) notes.push(note.trim());
          }
          return `renamed to "${nn}" — ${written} file${written === 1 ? '' : 's'} written${notes.length ? `\n${notes.join('\n')}` : ''}`;
        } catch (e) {
          return `ERROR: ${e?.message || e}`;
        }
      },
    },
    ]
    : [];
  return [
    testTool,
    gitTool,
    gitWriteTool,
    createPerfTool({ root: scope.root }),
    ...createTimetravelTools({ root: scope.root }),
    // v0.41.0 (checklist §10): the data plane — query/inspect the project db
    // (read-only default), resolve vault secret REFS (values never surface),
    // pull OpenAPI/GraphQL schemas into context + generate client stubs.
    createDbTool({ root: scope.root }),
    createSecretTool({}),
    createSchemaTool({ root: scope.root }),
    // v0.42.0 (checklist §10): browser automation + container orchestration —
    // both ride the machine's/repo's own drivers (never bundled; probed at
    // call time, absent = honest refusal), read/act split with gates.
    createBrowserTool({ root: scope.root }),
    createInspectImageTool({ scope }),
    createContainersTool({ root: scope.root }),
    // v0.43.0 (checklist §10): cloud resource management — the machine's own
    // aws/gcloud/az, gate-free inspect, gated deploy, honest refusals.
    createCloudTool({ root: scope.root }),
    // v0.50.0 (checklist §10): frontier toolchains — mobile / wasm+edge / ml /
    // hardware-embedded; the machine's own tools, probed at call time, never
    // bundled; gate-free status, gated build/run/template/flash/monitor.
    createFrontierTool({ root: scope.root }),
    // v0.54.0 (checklist §11): notebook support — nb_read + nb_edit ride the
    // SAME scope protections as the fs_* family: policy guard, containment,
    // the freshness guard (changed-since-read is refused), checkpoints.
    ...createNotebookTools({ scope }),
    // v0.55.0 (checklist §11): voice input — voice_transcribe sends a WAV to
    // the configured KEYLESS STT endpoint (risky: file bytes leave the
    // machine); broken files are refused before upload, .wav-only teaching
    // refusals elsewhere.
    ...createVoiceTools({ scope }),
    {
      name: 'todo',
      description:
        'Track a dependency-aware plan (todo v2). Call FIRST with the plan (all pending), then update statuses (in_progress / done) as you work. Items may declare "blocked_by" (ids that must be done first) — blocked items cannot start or finish until every blocker is done; the reply lists READY NOW items, start with those. Max 8 items, short texts. An empty items array clears the plan. Every todo call carries a one-sentence "why" — the plan IS decisions.',
      args: '{"items":[{"id":"1","text":"read the failing test","status":"in_progress"},{"id":"2","text":"patch it","status":"pending","blocked_by":["1"]}]}',
      render: (a) => `todo (${(a?.items || []).length} items)`,
      run: async ({ items } = {}) => {
        if (!Array.isArray(items)) return 'ERROR: items must be an array of {"id":..., "text":..., "status":"pending|in_progress|done", "blocked_by":["<id>"]}';
        if (!items.length) {
          todoState.latest = null;
          try { fs.rmSync(path.join(scope.root, '.buddy', 'todo.json'), { force: true }); } catch { /* best effort */ }
          return 'PLAN cleared — send a new plan whenever you need one.';
        }
        const norm = items.slice(0, 8).map((it, i) => ({
          id: it?.id != null && String(it.id).trim() ? String(it.id).trim() : String(i + 1),
          text: String(it?.text ?? `item ${i + 1}`).slice(0, 120),
          status: ['pending', 'in_progress', 'done'].includes(it?.status) ? it.status : 'pending',
          blocked_by:
            it?.blocked_by == null
              ? []
              : (Array.isArray(it.blocked_by) ? it.blocked_by : [it.blocked_by]).map((s) => String(s).trim()).filter(Boolean),
          ...(it?.notes ? { notes: String(it.notes).slice(0, 80) } : {}),
        }));
        // ── DAG validation (todo v2) — a broken plan is refused, not stored.
        const ids = new Set(norm.map((it) => it.id));
        const dup = norm.find((it, i) => norm.findIndex((x) => x.id === it.id) !== i);
        if (dup) return `ERROR: duplicate item id "${dup.id}" — ids must be unique`;
        for (const it of norm) {
          if (it.blocked_by.includes(it.id)) return `ERROR: item "${it.id}" cannot block itself`;
          const unknown = it.blocked_by.filter((b) => !ids.has(b));
          if (unknown.length) return `ERROR: item "${it.id}" blocked_by unknown id ${unknown.map((u) => `"${u}"`).join(', ')} — valid ids: ${[...ids].join(', ')}`;
        }
        const violations = [];
        for (const it of norm) {
          if (it.status === 'pending' || !it.blocked_by.length) continue;
          const open = it.blocked_by.map((b) => norm.find((x) => x.id === b)).filter((x) => x && x.status !== 'done');
          if (open.length) violations.push(`"${it.id}" (${it.status}) is blocked by ${open.map((x) => `"${x.id}" (${x.status})`).join(', ')}`);
        }
        if (violations.length) {
          return `ERROR: blocked_by violated — a blocked item cannot start or finish until every blocker is done. ${violations.slice(0, 3).join('; ')}. Fix the statuses or the blocked_by lists.`;
        }
        todoState.latest = norm;
        // v0.15.0 — persist the plan so `buddy mcp-serve` (and future
        // processes) can read it: the shared todo state becomes a durable
        // cross-agent surface. Best-effort — never block the tool on it.
        try {
          const todoFile = path.join(scope.root, '.buddy', 'todo.json');
          fs.mkdirSync(path.dirname(todoFile), { recursive: true });
          fs.writeFileSync(todoFile, JSON.stringify({ savedAt: new Date().toISOString(), items: norm }, null, 2));
        } catch { /* persistence is a bonus, not a requirement */ }
        const mark = (s) => (s === 'done' ? 'x' : s === 'in_progress' ? '~' : ' ');
        const lines = norm.map((it) => {
          let line = `- [${mark(it.status)}] #${it.id} ${it.text}`;
          if (it.blocked_by.length) line += ` (after #${it.blocked_by.join(', #')})`;
          if (it.notes) line += ` - ${it.notes}`;
          return line;
        });
        const ready = norm.filter((it) => it.status === 'pending' && it.blocked_by.every((b) => norm.find((x) => x.id === b)?.status === 'done'));
        const readyLine = ready.length && norm.some((it) => it.status !== 'pending')
          ? `\nREADY NOW: ${ready.map((it) => `#${it.id}`).join(', ')} — unblocked, start here.`
          : '';
        return `PLAN (${norm.filter((x) => x.status === 'done').length}/${norm.length} done):\n${lines.join('\n')}${readyLine}\nKeep statuses updated as you progress.`;
      },
    },
    {
      name: 'fs_list',
      get description() {
        return 'List files in a directory of this repo.' + scope.rootsInfo();
      },
      args: '{"dir":"src"}',
      render: (a) => `fs_list ${a?.dir || '.'}`,
      run: async ({ dir = '' } = {}) => scope.list(dir).join('\n') || '(empty)',
    },
    {
      name: 'fs_read',
      get description() {
        return 'Read a file (capped). Read before editing anything. Big file? Pass offset (1-based line) and limit (lines) to page through it. Paths may address /add-dir roots as "<alias>/relative/path".';
      },
      args: '{"path":"src/file.js","offset":1,"limit":400}',
      render: (a) => `fs_read ${a?.path}${a?.offset ? ` @${a.offset}` : ''}`,
      run: async ({ path: p, offset, limit } = {}) => {
        const hasPage = offset != null || limit != null;
        if (!hasPage) {
          const r = scope.read(p);
          return `FILE ${p}${r.truncated ? ' (truncated)' : ''}:\n${r.content}`;
        }
        // Line paging (v0.65): big files must not die at the 30k char cap —
        // page like Claude Code's Read: offset is 1-BASED, limit caps lines.
        const off = Math.max(1, Math.round(Number(offset) || 1));
        const lim = Math.min(2000, Math.max(1, Math.round(Number(limit) || 400)));
        const r = scope.read(p, 200_000);
        if (!r || !r.content) return `ERROR: cannot read ${p}`;
        const lines = r.content.split('\n');
        if (lines.length > 1 && lines.at(-1) === '') lines.pop(); // trailing \n is not a line
        const total = lines.length;
        if (off > total) return `FILE ${p}: has ${total} line${total === 1 ? '' : 's'} — offset ${off} is past the end`;
        const slice = lines.slice(off - 1, off - 1 + lim);
        const last = off - 1 + slice.length;
        const more = last < total ? ` — MORE LINES EXIST: continue with offset ${last + 1}` : '';
        const capNote = r.truncated ? ' (read cap hit — later lines unseen)' : '';
        return `FILE ${p} [lines ${off}-${last} of ${total}]${capNote}:\n${slice.join('\n')}${more}`;
      },
    },
    {
      name: 'fs_search',
      get description() {
        return 'Search the repo (substring or regex; covers /add-dir roots too — their hits come back prefixed "alias/"). Cheapest way to locate code.';
      },
      args: '{"needle":"pattern","regex":false}',
      render: (a) => `fs_search ${JSON.stringify(a?.needle ?? '')}`,
      run: async ({ needle, regex = false } = {}) => {
        const hits = scope.search(String(needle), { regex: Boolean(regex) });
        return hits.map((h) => `${h.file}:${h.line}: ${h.text}`).join('\n') || '(no matches)';
      },
    },
    {
      name: 'glob',
      description:
        'Find files by path pattern (NO content search — use fs_search for that). Supports ** globstars, *, ?, [abc] and {a,b} braces: "src/**/*.js", "test/**/*.{test,spec}.js". An "alias/…" prefix targets a /add-dir root; a plain pattern covers every root.',
      args: '{"pattern":"src/**/*.js"}',
      render: (a) => `glob ${a?.pattern}`,
      run: async ({ pattern } = {}) => {
        let hits;
        try {
          hits = scope.glob(pattern);
        } catch (e) {
          return `ERROR: ${e.message}`;
        }
        if (!hits.length) return `(no files match ${String(pattern).trim()})`;
        const shown = hits.slice(0, 200);
        return `${hits.length} file(s):\n${shown.join('\n')}${hits.length > shown.length ? `\n… (+${hits.length - shown.length} more — narrow the pattern)` : ''}`;
      },
    },
    {
      name: 'symbol_search',
      description:
        'Find function/class/type definitions by name across the repo (exact → prefix → substring). Cheaper than fs_search when you know roughly WHAT you seek but not where.',
      args: '{"needle":"createChat","limit":10}',
      render: (a) => `symbol_search ${JSON.stringify(a?.needle ?? '')}`,
      run: async ({ needle, limit = 20 } = {}) => {
        if (!needle) return 'ERROR: needle required';
        const hits = searchDefs(syms().defs, needle, { limit: Math.min(Number(limit) || 20, 40) });
        return hits.length ? hits.map(formatDef).join('\n') : `(no definitions match ${String(needle)})`;
      },
    },
    {
      name: 'go_to_def',
      description: 'Jump to the definition of a symbol. Ambiguous names list every candidate so you can pick by file.',
      args: '{"symbol":"buildSymbolIndex"}',
      render: (a) => `go_to_def ${a?.symbol}`,
      run: async ({ symbol } = {}) => {
        if (!symbol) return 'ERROR: symbol required';
        const hits = searchDefs(syms().defs, symbol, { limit: 10 }).filter((d) => d.name === String(symbol));
        if (!hits.length) return `ERROR: no definition of "${symbol}" found in the index (dynamic or renamed defs are invisible to a regex index — try symbol_search with a looser needle)`;
        return hits.length === 1 ? formatDef(hits[0]) : `"${symbol}" is defined ${hits.length} times:\n${hits.map(formatDef).join('\n')}`;
      },
    },
    {
      name: 'find_refs',
      description: 'Every place a symbol NAME appears (word match, includes comments — a regex index, not a compiler). The definition line is not tagged separately; use go_to_def for it.',
      args: '{"symbol":"extractDefs"}',
      render: (a) => `find_refs ${a?.symbol}`,
      run: async ({ symbol } = {}) => {
        if (!symbol) return 'ERROR: symbol required';
        const { hits, files, truncated } = findRefsIn(scope.list('', { max: 900, maxDepth: 8 }).filter((f) => /\.(js|mjs|cjs|jsx|ts|tsx|py|go|rs|rt)$/.test(f)), scope.root, String(symbol));
        if (!hits.length) return `(no references to "${symbol}" in code files)`;
        const lines = hits.map((h) => `${h.file}:${h.line}: ${h.text}`);
        return `${hits.length} reference${hits.length === 1 ? '' : 's'} across ${files} file${files === 1 ? '' : 's'}${truncated ? ' (capped — narrow with fs_search if needed)' : ''}:\n${lines.join('\n')}`;
      },
    },
    {
      name: 'impact',
      description: 'Impact analysis: who imports the file that defines this symbol, and who references the name — "what breaks if I change this?"',
      args: '{"symbol":"LocalScope"}',
      render: (a) => `impact ${a?.symbol}`,
      run: async ({ symbol } = {}) => {
        if (!symbol) return 'ERROR: symbol required';
        const idx = syms();
        const defs = idx.defs.filter((d) => d.name === String(symbol));
        if (!defs.length) return `ERROR: "${symbol}" is not in the index — try symbol_search first`;
        const parts = [];
        for (const d of defs.slice(0, 3)) {
          const importerList = [...(idx.importers.get(d.file) || [])].slice(0, 20);
          const { hits } = findRefsIn(scope.list('', { max: 900, maxDepth: 8 }).filter((f) => /\.(js|mjs|cjs|jsx|ts|tsx|py|go|rs)$/.test(f)), scope.root, String(symbol));
          const refFiles = [...new Set(hits.map((h) => h.file))].filter((f) => f !== d.file).slice(0, 20);
          parts.push(
            `${formatDef(d)}\n  imported by: ${importerList.length ? importerList.join(', ') : '(nothing imports this file)'}\n  referenced in: ${refFiles.length ? refFiles.join(', ') : '(name appears only in its own file)'}`
          );
        }
        return parts.join('\n');
      },
    },
    ...lspToolDefs,
    {
      name: 'fs_write',
      description: 'Create or fully rewrite a file. Prefer fs_replace for existing files. Include a one-sentence "why" — writes are decisions.',
      args: '{"path":"src/file.js","content":"full new file content"}',
      risky: true,
      render: (a) => `fs_write ${a?.path}`,
      preview: (a) => previewWrite(scope, a?.path, a?.content),
      run: async ({ path: p, content }) => {
        if (typeof content !== 'string' || !content.trim()) return 'ERROR: content required';
        const gate = await typeCheckContent(p, content);
        if (gate) return gate;
        const r = scope.write(p, content);
        const diag = await postEditNotes(r.path);
        return `OK ${r.op} ${r.path} (${r.bytes} bytes)${diag}`;
      },
    },
    {
      name: 'fs_replace',
      description:
        'Replace an exact snippet in a file — must match exactly once unless you pass replace_all:true (then every occurrence changes). If the file changed since you read it, fs_read it again first.',
      args: '{"path":"src/file.js","find":"exact existing snippet","replace":"new snippet","replace_all":false}',
      risky: true,
      render: (a) => `fs_replace ${a?.path}${a?.replace_all ? ' (all)' : ''}`,
      preview: (a) => previewReplace(scope, a?.path, a?.find, a?.replace),
      run: async ({ path: p, find, replace, replace_all = false }) => {
        if (typeof find !== 'string' || !find) return 'ERROR: find required';
        const r = scope.replace(p, find, String(replace ?? ''), { replace_all: Boolean(replace_all) });
        const diag = await postEditNotes(r.path);
        return `OK replaced ${r.count > 1 ? `${r.count} occurrences` : 'snippet'} in ${r.path}${diag}`;
      },
    },
    {
      name: 'fs_edit',
      // v0.65 alias: models with Claude-Code muscle memory call fs_edit and
      // used to eat an "unknown tool" round-trip. Same contract as fs_replace.
      description:
        'Replace an exact snippet in a file — alias of fs_replace (same args: path, find, replace, replace_all). Must match exactly once unless replace_all:true.',
      args: '{"path":"src/file.js","find":"exact existing snippet","replace":"new snippet","replace_all":false}',
      risky: true,
      render: (a) => `fs_edit ${a?.path}${a?.replace_all ? ' (all)' : ''}`,
      preview: (a) => previewReplace(scope, a?.path, a?.find, a?.replace),
      run: async ({ path: p, find, replace, replace_all = false }) => {
        if (typeof find !== 'string' || !find) return 'ERROR: find required';
        const r = scope.replace(p, find, String(replace ?? ''), { replace_all: Boolean(replace_all) });
        const diag = await postEditNotes(r.path);
        return `OK replaced ${r.count > 1 ? `${r.count} occurrences` : 'snippet'} in ${r.path}${diag}`;
      },
    },
    {
      name: 'multi_edit',
      description:
        'Apply several exact-snippet edits to ONE file atomically — every edit must match exactly once (or set replace_all on that edit), otherwise NOTHING is written and you get the precise failing edit. Prefer this over repeated fs_replace calls when changing 2+ spots in the same file.',
      args: '{"path":"src/file.js","edits":[{"find":"old name","replace":"new name"},{"find":"x = 1","replace":"x = 2","replace_all":true}]}',
      risky: true,
      maxCalls: 4,
      render: (a) => `multi_edit ${a?.path} (${(a?.edits || []).length} edits)`,
      preview: (a) => previewMultiEdit(scope, a?.path, a?.edits),
      run: async ({ path: p, edits }) => {
        const r = scope.multiReplace(p, edits);
        const diag = await postEditNotes(r.path);
        return `OK multi_edit ${r.path}: ${r.edits} edit${r.edits === 1 ? '' : 's'} applied (${r.bytes} bytes now)${diag}`;
      },
    },
    {
      name: 'fs_append',
      description: 'Append lines to the end of a file.',
      args: '{"path":"notes.md","content":"text"}',
      risky: true,
      render: (a) => `fs_append ${a?.path}`,
      preview: (a) => previewAppend(a?.content),
      run: async ({ path: p, content }) => {
        if (typeof content !== 'string' || !content.trim()) return 'ERROR: content required';
        const r = scope.append(p, content);
        const diag = await postEditNotes(r.path);
        return `OK ${r.op} ${r.path}${diag}`;
      },
    },
    {
      name: 'workspace_add',
      description:
        'Mount another directory into this session as "<alias>/relative/path". Use this when the user asks you to review or work on a project outside the current workspace — do NOT tell them to relaunch Buddy. mode:"ro" is the safe choice for reviews; mode:"rw" is required for edits. The mount persists in .buddy/settings.json and asks for approval.',
      args: '{"path":"/home/me/other-project","alias":"other","mode":"ro"}',
      risky: true,
      render: (a) => `workspace_add ${a?.path}${a?.mode ? ` (${a.mode})` : ''}`,
      run: async ({ path: rawPath, alias, mode = 'ro' } = {}) => {
        if (!rawPath) return 'ERROR: path required (absolute or relative to the workspace root)';
        if (scope.extra.size >= MAX_EXTRA_ROOTS) return `ERROR: workspace root cap reached (${MAX_EXTRA_ROOTS}) — remove one with workspace_remove first`;
        const abs = path.isAbsolute(String(rawPath)) ? path.resolve(String(rawPath)) : path.resolve(scope.root, String(rawPath));
        let st;
        try { st = fs.statSync(abs); } catch { return `ERROR: no such directory: ${abs}`; }
        if (!st.isDirectory()) return `ERROR: not a directory: ${abs}`;
        const existing = [...scope.extra.entries()].find(([, r]) => r.root === abs);
        if (existing) return `already mounted as "${existing[0]}/" (${scope.rootMode(existing[0])}) — address files as "${existing[0]}/relative/path"`;
        const want = mode === 'rw' ? 'rw' : 'ro';
        const a = String(alias || '').trim() || pickAlias(aliasFor(abs), new Set(scope.extra.keys()), scope.root);
        try {
          scope.addRoot(a, abs, { mode: want });
        } catch (e) {
          return `ERROR: ${e.message}`;
        }
        try { addProjectDir(scope.root, abs, { mode: want }); } catch { /* session mount still works if settings are read-only */ }
        if (sandbox && Array.isArray(sandbox.bindRoots)) sandbox.bindRoots.push({ path: abs, mode: want });
        return `mounted "${a}/" → ${abs} (${want === 'ro' ? 'read-only' : 'read-write'}). Address files as "${a}/relative/path"; fs_read/fs_search/glob cover it now.${want === 'ro' ? ' Writes are refused until it is re-added rw.' : ''}`;
      },
    },
    {
      name: 'workspace_list',
      description: 'List the workspace roots this session can address. Main-root paths have no prefix; extra roots use "<alias>/relative/path".',
      args: '{}',
      render: () => 'workspace_list',
      run: async () => {
        const rows = [`- . → ${scope.root} (rw)`];
        for (const [a, r] of scope.extra) rows.push(`- ${a}/ → ${r.root} (${scope.rootMode(a)})`);
        return rows.join('\n');
      },
    },
    {
      name: 'workspace_remove',
      description: 'Unmount an extra workspace root by alias. This does not delete the directory; it only removes access from this session and the project settings.',
      args: '{"alias":"other"}',
      risky: true,
      render: (a) => `workspace_remove ${a?.alias || ''}`,
      run: async ({ alias } = {}) => {
        const a = String(alias || '').trim().toLowerCase();
        if (!a) return 'ERROR: alias required (workspace_list shows aliases)';
        const repo = scope.extra.get(a);
        if (!repo) return `ERROR: no extra root named "${a}" — workspace_list shows what is mounted`;
        const abs = repo.root;
        scope.removeRoot(a);
        if (sandbox && Array.isArray(sandbox.bindRoots)) sandbox.bindRoots = sandbox.bindRoots.filter((r) => r.path !== abs);
        try { removeProjectDir(scope.root, abs); } catch { /* session unmount already happened */ }
        return `unmounted "${a}/" (${abs}); the directory itself is untouched`;
      },
    },
    {
      name: 'harness_propose',
      description:
        'Propose ONE durable harness edit when a task proves an instruction, memory entry, tool-guidance line or skill is missing or wrong. Allowed paths: systemprompt.md, guardrails.md, MEMORY.md, tool_guidance.md, skills/<name>/*.md. The proposal is validated (size caps, no grader vocabulary, triggered skills referenced) and backed up; it asks for approval. Most tasks should propose nothing.',
      args: '{"path":"tool_guidance.md","content":"full new file content"}',
      risky: true,
      render: (a) => `harness_propose ${a?.path || ''}`,
      run: async ({ path: relPath, content } = {}) => {
        const rel = String(relPath || '').trim();
        if (!rel || typeof content !== 'string') return 'ERROR: path and content (full file text) are required';
        let current = {};
        try { current = loadHarness(scope.root); } catch { /* first run */ }
        const errors = validateHarnessProposal({ [rel]: content }, current);
        if (errors.length) return `ERROR: proposal rejected:\n- ${errors.join('\n- ')}`;
        const applied = applyHarnessProposal(scope.root, { [rel]: content });
        return `harness updated: ${applied.join(', ')} (a timestamped backup was written under .buddy/harness/backups/)`;
      },
    },
    {
      name: 'bash',
      get description() {
        const base =
          'Run ONE simple command (no pipes/redirects/chains/sudo/network; git is read-only here — commit/merge/rebase via the git_write tool). Use for tests, builds, version checks, read-only git (status/diff/log/branch/show). Reads, tests and builds run without approval; destructive commands (rm, git checkout --/restore) pause for the user. Optional cwd:"alias/subdir" runs the command inside an extra workspace root (or a subdir of this one).';
        // Live getter: /sandbox toggles mid-session and the next system-prompt
        // build already tells the model the boundary changed.
        if (!sandbox || !sandbox.enabled) return base;
        const scopeNote = sandbox.fsRestricted
          ? (sandbox.mode === 'workspace-read'
            ? 'The workspace is READ-ONLY: commands that write files will fail.'
            : 'The workspace is writable; the host filesystem is read-only.')
          : 'Filesystem writes are NOT confined by this backend; only HOME is restricted.';
        const netNote = sandbox.networkIsolated
          ? 'every run has NO network (DNS/sockets fail instantly)'
          : 'network is NOT isolated on this backend';
        return `${base} SANDBOX IS ON (${sandbox.mode}): ${netNote} and HOME is an empty sandbox dir — do not attempt fetches or network diagnostics. ${scopeNote}`;
      },
      args: '{"command":"npm test","cwd":"other"}',
      // v0.64.1: the GATE is per command (riskyWhen) — reads/tests/builds run
      // silent, only rm-family and work-discarding git ask. `risky: true`
      // STAYS for the why-contract (every command is a decision) and the
      // sub-agent tool filter; riskyWhen wins at the gate (chat.js +
      // subagents.js both prefer it when present). See BASH_DANGER above.
      risky: true,
      riskyWhen: (a) => isDangerousBash(a?.command),
      render: (a) => `bash ${a?.command}${a?.cwd ? ` @${a.cwd}` : ''}`,
      run: async ({ command, cwd }, ctx = {}) => {
        let runCwd = scope.root;
        if (cwd != null && String(cwd).trim()) {
          try { runCwd = scope.resolveCwd(String(cwd)); } catch (e) { return `ERROR: ${e.message}`; }
        }
        return fmtResult(await runBash(command, { cwd: runCwd, timeoutMs: bashTimeoutMs, signal: ctx.signal, sandbox: sandbox ? sandbox.spawnOverrides(runCwd) : null }));
      },
    },
  ];
}
