// testrunner.js — Build 17 (P1): the test debugging suite.
//
// A dedicated `test` tool so the model stops hand-rolling `npm test` guesses
// through bash: one call runs the project's tests with per-framework
// detection, `file::name` single-test targeting, rerun-only-failures, and a
// STRUCTURED pass/fail/skip summary parsed from runner output (the raw TAP
// soup is capped and trimmed — the model gets the verdict, the failure list,
// and a short output tail).
//
// Frameworks (auto-detected, first match wins):
//   go      — go.mod present              → go test [-run re] [pkg]
//   pytest  — pytest.ini/pyproject/pytest in requirements → pytest [-k pat] [file] -q
//   node    — test files matching test pattern + node --test (this repo's stack;
//             zero-dep: no npm install needed, no script required)
//   npm     — package.json scripts.test exists → npm test (as-is; filters
//             unsupported by arbitrary scripts — documented honestly)
//
// The failure memory (lastFailures) lives in the tool closure: one session's
// reruns, in order, no disk state.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { baseSpawnEnv } from '../util.js';

const OUT_TAIL = 6000;
const DEFAULT_TIMEOUT_MS = 120000;

/** Parse a `path::name` target. Pure. Returns { file, name } (both nullable). */
export function parseTarget(target) {
  const s = String(target || '').trim();
  if (!s) return { file: null, name: null };
  const idx = s.indexOf('::');
  if (idx === -1) return { file: normalizeRel(s), name: null };
  return { file: normalizeRel(s.slice(0, idx)), name: s.slice(idx + 2).trim() };
}

function normalizeRel(p) {
  const s = String(p || '').trim().replace(/\\/g, '/');
  if (!s || s === '.') return null;
  try {
    const rel = path.relative('.', path.resolve(s)).split(path.sep).join('/');
    return rel && rel !== '.' ? rel : null;
  } catch {
    return s;
  }
}

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Detect the project's test runner. Pure over the filesystem. */
export function detectTestRunner(root) {
  const has = (p) => fs.existsSync(path.join(root, p));
  if (has('go.mod')) return { kind: 'go', cmd: 'go' };
  if (has('pytest.ini') || has('pyproject.toml') || has('setup.cfg')) {
    const req = (() => {
      try {
        return fs.readFileSync(path.join(root, 'requirements.txt'), 'utf8');
      } catch {
        return '';
      }
    })();
    if (has('pytest.ini') || has('pyproject.toml') || /pytest/.test(req)) return { kind: 'pytest', cmd: 'pytest' };
  }
  let pkg = null;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  } catch {
    /* not a package */
  }
  const testFiles = (() => {
    try {
      return fs.readdirSync(path.join(root, 'test')).filter((f) => /\.(test|spec)\.[cm]?js$/.test(f));
    } catch {
      return [];
    }
  })();
  // node:test direct beats npm: works with zero installed deps (this repo's
  // own rule — `npm test` would need node_modules; `node --test` does not).
  if (testFiles.length) return { kind: 'node', cmd: 'node' };
  if (pkg?.scripts?.test) return { kind: 'npm', cmd: 'npm' };
  return null;
}

/** Build the runner command. Pure. Returns { args, note }. */
export function buildCommand(runner, { file = null, name = null, rerunFiles = null, rerunPattern = null } = {}) {
  if (runner.kind === 'node') {
    const args = ['--test', '--test-concurrency=4'];
    if (rerunPattern) args.push(`--test-name-pattern=${rerunPattern}`);
    else if (name) args.push(`--test-name-pattern=${escapeRe(name)}`);
    if (rerunFiles?.length) args.push(...rerunFiles);
    else if (file) args.push(file);
    return { args, note: null };
  }
  if (runner.kind === 'pytest') {
    const args = ['-q'];
    if (name) args.push('-k', escapeRe(name).replace(/\\\\/g, '\\'));
    if (rerunFiles?.length) args.push(...rerunFiles);
    else if (file) args.push(file);
    return { args, note: null };
  }
  if (runner.kind === 'go') {
    const args = ['test'];
    if (rerunPattern || name) args.push('-run', escapeRe(rerunPattern || name));
    args.push(...(rerunFiles?.length ? rerunFiles : file ? ['./' + path.dirname(file) + '/...'] : ['./...']));
    return { args, note: null };
  }
  // npm — arbitrary script, filters unsupported (honest limitation)
  return { args: ['test'], note: 'npm test runs whole-suite only — single-test filters unsupported for custom scripts' };
}

/** Parse runner output into a structured result. Pure. */
export function parseResults(kind, stdout, { durationMs = 0, timedOut = false, code = 0 } = {}) {
  // A caller may run with FORCE_COLOR (or a child may emit SGR despite NO_COLOR);
  // parse the plain text so the summary never collapses to "? run · ? passed".
  const text = String(stdout || '').replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '');
  const out = { ok: false, total: null, passed: null, failed: null, skipped: null, durationMs, timedOut, failures: [], kind };
  if (timedOut) {
    out.timedOut = true;
    out.summary = `tests TIMED OUT after ${Math.round(durationMs / 1000)}s`;
    return out;
  }
  if (kind === 'node') {
    // Two dialects: spec (TTY) prints "ℹ tests 2", TAP (piped — our case,
    // spawnSync captures through a pipe) prints "# tests 2".
    const num = (key) => {
      const m = new RegExp(`^(?:ℹ|#) ${key} (\\d+)`, 'm').exec(text);
      return m ? Number(m[1]) : null;
    };
    out.total = num('tests');
    out.passed = num('pass');
    out.failed = num('fail');
    out.skipped = num('skipped') ?? num('cancelled') ?? 0;
    // spec format: "✖ name (1.2ms)" (excluding the "failing tests:" header
    // line) · TAP fallback: "not ok N - name"
    const seen = new Set();
    for (const m of text.matchAll(/^✖ (?!failing tests)(.+?) \([\d.]+ms\)$/gm)) {
      if (!seen.has(m[1])) {
        seen.add(m[1]);
        out.failures.push({ name: m[1] });
      }
    }
    if (!out.failures.length) {
      for (const m of text.matchAll(/^not ok \d+ - (.+)$/gm)) {
        if (!seen.has(m[1])) {
          seen.add(m[1]);
          out.failures.push({ name: m[1] });
        }
      }
    }
    out.ok = code === 0 && out.failed === 0;
    const executed = out.total === null ? '?' : Math.max(0, out.total - out.skipped);
    out.summary = `tests: ${executed} run · ${out.passed ?? '?'} passed · ${out.failed ?? '?'} failed · ${out.skipped ?? 0} skipped (${(durationMs / 1000).toFixed(1)}s)`;
    if (code !== 0 && out.failed === 0) out.summary += ` — runner exited with code ${code}`;
    return out;
  }
  if (kind === 'pytest') {
    // Parse each count independently: successful runs have no "failed" field,
    // and pytest can reorder summary counts or report collection errors.
    const summary = text.split('\n').findLast((line) => /\bin [\d.]+s/.test(line)) || '';
    const count = (label) => {
      const m = new RegExp(`(\\d+) ${label}\\b`).exec(summary);
      return m ? Number(m[1]) : 0;
    };
    if (summary) {
      out.failed = count('failed') + count('error') + count('errors');
      out.passed = count('passed');
      out.skipped = count('skipped');
      out.total = out.failed + out.passed + out.skipped;
    }
    for (const f of text.matchAll(/^FAILED (.+)$/gm)) out.failures.push({ name: f[1] });
    out.ok = code === 0 && out.failed === 0;
    out.summary = out.total !== null ? `tests: ${out.total} run · ${out.passed} passed · ${out.failed} failed · ${out.skipped} skipped (${(durationMs / 1000).toFixed(1)}s)` : `pytest ${out.ok ? 'passed' : `FAILED (exit ${code})`}`;
    if (out.total !== null && code !== 0 && out.failed === 0) out.summary += ` — runner exited with code ${code}`;
    return out;
  }
  if (kind === 'go') {
    for (const f of text.matchAll(/^--- FAIL: (\S+)/gm)) out.failures.push({ name: f[1] });
    out.ok = code === 0;
    out.failed = out.failures.length;
    out.summary = out.ok ? `go test OK (${(durationMs / 1000).toFixed(1)}s)` : `go test FAILED — ${out.failures.length} failing (${(durationMs / 1000).toFixed(1)}s)`;
    return out;
  }
  // npm/generic: verdict only, output tail carries the detail
  out.ok = code === 0;
  out.summary = out.ok ? `npm test passed (${(durationMs / 1000).toFixed(1)}s)` : `npm test FAILED (exit ${code}, ${(durationMs / 1000).toFixed(1)}s)`;
  return out;
}

/** Format the tool observation for the model. Pure. */
export function formatTestReport(res, { target = null, note = null } = {}) {
  const lines = [res.summary ?? (res.ok ? 'tests passed' : 'tests FAILED')];
  if (note) lines.push(`(note: ${note})`);
  if (res.failures?.length) {
    lines.push('FAILING:');
    for (const f of res.failures.slice(0, 20)) lines.push(`  ✖ ${f.name}`);
    if (res.failures.length > 20) lines.push(`  … (+${res.failures.length - 20} more)`);
    lines.push('Rerun just these: use the test tool with rerun_failures: true.');
  }
  if (res.timedOut) lines.push('The run was killed at the timeout — narrow the target (file::name) and retry.');
  return lines.join('\n');
}

const TEST_OBS_TAIL = 6000;

/**
 * Parse `node --test --experimental-test-coverage` tables (v0.23.0).
 * Both dialects: TTY spec lines start with ℹ, piped TAP lines with #.
 * Returns { all: {line, branch, funcs} | null, files: [{file, line, branch, funcs, uncovered}] }.
 */
export function parseCoverageTable(stdout) {
  const rows = [];
  let all = null;
  for (const raw of String(stdout || '').split('\n')) {
    const line = raw.replace(/^[ℹ#]\s?/, '').trim();
    // file | line % | branch % | funcs % | uncovered lines
    const m = /^(all files|.+?\.[cm]?js|.+?\.ts)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*(.*)$/i.exec(line);
    if (!m) continue;
    const row = { file: m[1].trim(), line: Number(m[2]), branch: Number(m[3]), funcs: Number(m[4]), uncovered: m[5].trim() };
    if (/^all files$/i.test(row.file)) all = { line: row.line, branch: row.branch, funcs: row.funcs };
    else rows.push(row);
  }
  return { all, files: rows };
}

/** The coverage verdict the model sees: totals + the least-covered files first. */
export function formatCoverageReport(coverage, { maxFiles = 8 } = {}) {
  if (!coverage?.files?.length) {
    if (coverage?.all) {
      return `COVERAGE (${coverage.kind || 'all files'}): lines ${coverage.all.line}%${coverage.all.branch ? ` · branch ${coverage.all.branch}%` : ''}${coverage.all.funcs ? ` · funcs ${coverage.all.funcs}%` : ''}\n${coverage.note || 'No per-file table from this runner.'}`;
    }
    return 'COVERAGE: the run produced no coverage table (are there any test files at all?).';
  }
  const total = coverage.all ? `COVERAGE (all files): lines ${coverage.all.line}% · branch ${coverage.all.branch}% · funcs ${coverage.all.funcs}%` : 'COVERAGE (totals unavailable in this node version):';
  const worst = [...coverage.files].sort((a, b) => a.line - b.line).slice(0, maxFiles);
  const lines = worst.map((f) => `  ${f.file} — lines ${f.line}%${f.uncovered ? ` (uncovered: ${f.uncovered})` : ''}`);
  return `${total}\nleast-covered files:\n${lines.join('\n')}${coverage.files.length > maxFiles ? `\n  … +${coverage.files.length - maxFiles} more` : ''}\nWrite tests for the top gaps, then rerun with {"coverage":true}.`;
}

/** Pick the best coverage runner available in this project. Pure over the
 *  filesystem: local c8/nyc beat node's built-in; pytest-cov and go -cover
 *  need no extra dependency beyond the project's own tooling. */
export function detectCoverageRunner(runner, root) {
  if (!runner) return null;
  if (runner.kind === 'node') {
    for (const [bin, kind] of process.platform === 'win32' ? [] : [['c8', 'c8'], ['nyc', 'nyc']]) {
      const cmd = path.join(root, 'node_modules', '.bin', bin);
      if (fs.existsSync(cmd)) {
        return { kind, cmd, args: ['node', '--test', '--test-concurrency=4'] };
      }
    }
    return { kind: 'node', cmd: 'node', args: ['--test', '--test-concurrency=4', '--experimental-test-coverage'] };
  }
  if (runner.kind === 'pytest') return { kind: 'pytest-cov', cmd: 'pytest', args: ['-q', '--cov', '--cov-report=term-missing'] };
  if (runner.kind === 'go') return { kind: 'go-cover', cmd: 'go', args: ['test', '-cover', './...'] };
  return null;
}

/** Parse c8/nyc (istanbul) text tables. */
export function parseIstanbulCoverage(stdout) {
  const text = String(stdout || '').replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '');
  let all = null;
  const files = [];
  for (const raw of text.split('\n')) {
    if (!raw.includes('|')) continue;
    const cells = raw.split('|').map((c) => c.trim());
    if (cells.length < 4) continue;
    const name = cells[0].replace(/^\.\//, '');
    if (!name || /^file$/i.test(name)) continue;
    const nums = cells.slice(1, 5).map((c) => Number.parseFloat(c.replace('%', '')));
    if (nums.length < 3 || nums.some((n) => !Number.isFinite(n))) continue;
    const row = { file: name, line: nums[3] ?? nums[2], branch: nums[1] ?? 0, funcs: nums[2] ?? 0, uncovered: cells[5] || '' };
    if (/^all files$/i.test(name)) all = { line: row.line, branch: row.branch, funcs: row.funcs };
    else files.push(row);
  }
  return { all, files };
}

/** Parse pytest-cov's term-missing table and go test -cover's summary. */
export function parsePytestCoverage(stdout) {
  const text = String(stdout || '').replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '');
  let all = null;
  const files = [];
  for (const raw of text.split('\n')) {
    const m = /^(\S.*?)\s+(\d+)\s+(\d+)\s+(\d+)%\s*(.*)$/.exec(raw.trim());
    if (!m) continue;
    const row = { file: m[1].trim(), line: Number(m[4]), branch: 0, funcs: 0, uncovered: m[5].trim() };
    if (/^TOTAL$/i.test(row.file)) all = { line: row.line, branch: 0, funcs: 0 };
    else files.push(row);
  }
  return { all, files };
}

export function parseGoCoverage(stdout) {
  const m = /coverage:\s*([\d.]+)% of statements/.exec(String(stdout || ''));
  return { all: m ? { line: Number(m[1]), branch: 0, funcs: 0 } : null, files: [] };
}

export function parseCoverageOutput(kind, stdout) {
  if (kind === 'node') return parseCoverageTable(stdout);
  if (kind === 'c8' || kind === 'nyc') return parseIstanbulCoverage(stdout);
  if (kind === 'pytest-cov') return parsePytestCoverage(stdout);
  if (kind === 'go-cover') return parseGoCoverage(stdout);
  return { all: null, files: [] };
}

/** Create the `test` tool. Failure memory lives in the closure (per session). */
const shellQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** Spawn a runner under the session sandbox when one is active. */
function spawnRunner(cmd, args, { cwd, timeoutMs, env, sandbox = null } = {}) {
  const over = sandbox ? sandbox.spawnOverrides(cwd) : null;
  // A sandboxed run never inherits the parent's secrets. The base env is the
  // same allowlist bash/user tools get; unsandboxed runs keep the caller env.
  const base = over ? baseSpawnEnv() : env;
  if (!over?.prefix) return spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: timeoutMs, env: { ...base, ...(over?.env || {}) } });
  const line = [cmd, ...args].map(shellQuote).join(' ');
  return spawnSync(`${over.prefix} ${line}`, { cwd, encoding: 'utf8', timeout: timeoutMs, shell: true, env: { ...base, ...over.env } });
}

export function createTestTool({ root = process.cwd(), timeoutMs = DEFAULT_TIMEOUT_MS, sandbox = null, scope = null } = {}) {
  let lastFailures = null; // [{file, name} | {file, name: null}] for rerun_failures
  return {
    name: 'test',
    description:
      'Run the project tests with per-framework detection (node --test / pytest / go / npm). args: {"target":"test/app.test.js::test name"} for one file/test, {"rerun_failures":true} to rerun only the last failures, {} for the whole suite. Prefer this over bash npm test.',
    args: '{"target":"test/app.test.js::name | file | (empty)","rerun_failures":false,"coverage":false,"root":"alias"}',
    render: (a) => `test ${a?.coverage ? '(coverage)' : a?.target ? a.target : a?.rerun_failures ? '(rerun failures)' : '(suite)'}`,
    maxCalls: 4,
    run: async ({ target = '', rerun_failures = false, coverage = false, root: rootArg = null } = {}) => {
      let runRoot = root;
      if (rootArg && scope) {
        try { runRoot = scope.resolveCwd(String(rootArg)); } catch (e) { return `ERROR: ${e.message}`; }
      }
      const runner = detectTestRunner(runRoot);
      if (!runner) {
        return 'ERROR: no test runner detected (no test/ dir with *.test.js, no package.json test script, no pytest/go markers).';
      }
      // Coverage (v0.23.0, external runners v0.78.0): local c8/nyc when the
      // project has them, node's built-in otherwise, pytest-cov and go -cover.
      if (coverage) {
        const covRunner = detectCoverageRunner(runner, runRoot);
        if (!covRunner) return `ERROR: no coverage runner for ${runner.kind} — run it via bash if the project has a custom setup.`;
        const childEnvC = { ...process.env };
        delete childEnvC.NODE_TEST_CONTEXT;
        const r = spawnRunner(covRunner.cmd, covRunner.args, { cwd: runRoot, timeoutMs, env: childEnvC, sandbox });
        const out = `${r.stdout || ''}\n${r.stderr || ''}`;
        if (covRunner.kind === 'pytest-cov' && /unrecognized arguments:\s*--cov|no such option:\s*--cov/i.test(out)) {
          return 'ERROR: pytest-cov is not installed — install it (pip install pytest-cov) or run coverage via bash.';
        }
        const cov = parseCoverageOutput(covRunner.kind, out);
        cov.kind = covRunner.kind;
        if (covRunner.kind === 'go-cover') cov.note = 'go test -cover reports one package total; use `go test -coverprofile` for per-file detail.';
        if (covRunner.kind === 'c8' || covRunner.kind === 'nyc') cov.note = `${covRunner.kind} table parsed from the project's local coverage binary.`;
        return formatCoverageReport(cov);
      }
      const { file, name } = parseTarget(target);
      let rerunFiles = null;
      let rerunPattern = null;
      if (rerun_failures) {
        if (!lastFailures?.length) return 'ERROR: no failures remembered — run the suite (or a target) first.';
        const files = [...new Set(lastFailures.map((f) => f.file).filter(Boolean))];
        const names = [...new Set(lastFailures.map((f) => f.name).filter(Boolean))];
        rerunFiles = files.length ? files : null;
        if (names.length) rerunPattern = names.map(escapeRe).join('|');
        if (runner.kind !== 'node' && runner.kind !== 'go') {
          // pytest/-k etc: narrow per-file; pattern support differs
          rerunPattern = null;
        }
      }
      const { args, note } = buildCommand(runner, { file, name, rerunFiles, rerunPattern });
      const t0 = Date.now();
      let res;
      let stdout = '';
      try {
        // Strip the parent's node:test context marker — a `node --test`
        // child spawned from inside another node:test run would otherwise
        // detect "recursive run()" and skip every file.
        const childEnv = { ...process.env };
        delete childEnv.NODE_TEST_CONTEXT;
        const r = spawnRunner(runner.cmd, args, { cwd: runRoot, timeoutMs, env: childEnv, sandbox });
        const durationMs = Date.now() - t0;
        stdout = `${r.stdout || ''}\n${r.stderr || ''}`;
        res = parseResults(runner.kind, stdout, { durationMs, timedOut: r.error?.code === 'ETIMEDOUT' || r.signal === 'SIGTERM', code: r.status ?? 1 });
        res.output = stdout.length > TEST_OBS_TAIL ? stdout.slice(-TEST_OBS_TAIL) : stdout;
      } catch (e) {
        return `ERROR: test run failed to start: ${e.message}`;
      }
      if (runner.kind === 'node' && (name || rerunPattern)) {
        // node --test with a name pattern that matches nothing still reports
        // the FILE as one passing test. A targeted run whose only ✔ lines are
        // file names did not execute a test — say so instead of green-lighting.
        const passedLines = [
          ...[...stdout.matchAll(/^✔ (.+?) \([\d.]+ms\)$/gm)].map((m) => m[1].trim()),
          ...[...stdout.matchAll(/^ok \d+ - (.+)$/gm)].map((m) => m[1].trim()),
        ];
        const onlyFileLevel = passedLines.length > 0 && passedLines.every((n) => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(n));
        const noneExecuted = (res.total !== null && res.passed === 0 && res.failed === 0 && res.skipped >= res.total) || onlyFileLevel;
        if (noneExecuted) {
          res.ok = false;
          res.summary += ' — no tests executed; they may not match or may be skipped';
        }
      }
      // Remember failures for rerun. Names carry over as a --test-name-pattern
      // (works suite-wide); a per-file list is only used when EVERY failure
      // came from a single targeted file.
      if (res.failures?.length) {
        lastFailures = res.failures.map((f) => ({ file: file || null, name: f.name }));
      } else if (!res.ok) {
        if (!rerun_failures || !lastFailures?.length) lastFailures = [{ file, name: null }];
      } else {
        lastFailures = null;
      }
      return `${formatTestReport(res, { target, note })}\n\n--- runner output (tail) ---\n${res.output}`;
    },
  };
}
