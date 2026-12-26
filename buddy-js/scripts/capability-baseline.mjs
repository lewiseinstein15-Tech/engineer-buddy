#!/usr/bin/env node
// Reproducible, local test baseline. Does not run live model/API probes.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

export function parseNodeTestSummary(text) {
  const get = name => {
    const matches = [...String(text).matchAll(new RegExp(`^# ${name} (\\d+)\\s*$`, 'gm'))];
    return matches.length ? Number(matches.at(-1)[1]) : null;
  };
  const summary = Object.fromEntries(['tests', 'suites', 'pass', 'fail', 'cancelled', 'skipped', 'todo'].map(k => [k, get(k)]));
  const skipped = [...String(text).matchAll(/^ok \d+ - (.+?) # SKIP(?: (.*))?$/gm)].map(m => ({ name: m[1].slice(0, 200), reason: (m[2] || 'not specified').slice(0, 200) }));
  return { ...summary, skippedTests: skipped };
}
function run(command, args, options = {}) {
  return spawnSync(command, args, { encoding: 'utf8', timeout: 300000, maxBuffer: 16 * 1024 * 1024, ...options });
}
function executableVersion(cmd, args = ['--version']) {
  const r = run(cmd, args, { timeout: 5000, maxBuffer: 100000 });
  if (r.error?.code === 'ENOENT') return { available: false, version: null };
  if (r.status !== 0) return { available: false, version: null, note: r.error?.code || `exit ${r.status ?? 'unknown'}` };
  return { available: true, version: String(r.stdout || r.stderr).split('\n')[0].trim().slice(0, 200) };
}
export function captureBaseline({ cwd = process.cwd() } = {}) {
  const head = run('git', ['rev-parse', 'HEAD'], { cwd, timeout: 5000 });
  const status = run('git', ['-c', 'core.fileMode=false', 'status', '--porcelain', '--untracked-files=all'], { cwd, timeout: 10000 });
  const start = Date.now();
  const tests = run('npm', ['test'], { cwd });
  const summary = parseNodeTestSummary(tests.stdout || '');
  const valid = summary.tests !== null && summary.pass !== null && summary.fail !== null && summary.skipped !== null;
  return {
    schemaVersion: 1,
    capturedAt: new Date().toISOString(),
    kind: 'local-test-baseline',
    git: { commit: head.status === 0 ? head.stdout.trim() : null, contentDirtyIgnoringFileModes: status.status === 0 ? Boolean(status.stdout.trim()) : null },
    environment: { platform: os.platform(), architecture: os.arch(), node: process.version, npm: executableVersion('npm', ['--version']), bwrap: executableVersion('bwrap'), prlimit: executableVersion('prlimit'), socat: executableVersion('socat', ['-V']), docker: executableVersion('docker'), ffmpeg: executableVersion('ffmpeg'), ffprobe: executableVersion('ffprobe') },
    test: { command: 'npm test', exitCode: tests.status, error: tests.error?.code || null, elapsedMs: Date.now() - start, summaryPresent: valid, ...summary },
    scope: { liveModelProbes: false, securityAudit: false, note: 'Test success does not certify model quality, isolation, deployment, or support for skipped capabilities.' },
  };
}
function main() {
  const args = process.argv.slice(2); let output = null;
  if (args.length) {
    if (args.length !== 2 || args[0] !== '--output' || !args[1]) { console.error('Usage: node scripts/capability-baseline.mjs [--output FILE]'); process.exitCode = 2; return; }
    output = args[1];
  }
  const result = captureBaseline(); const json = JSON.stringify(result, null, 2) + '\n';
  if (output) writeFileSync(output, json, { mode: 0o600 });
  console.log(json);
  if (result.test.exitCode !== 0 || !result.test.summaryPresent || result.test.fail !== 0 || result.test.cancelled !== 0) process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
