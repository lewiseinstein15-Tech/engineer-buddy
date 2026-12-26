// v0.71.0 — real sandbox backends: bwrap, macOS sandbox-exec, and the honest
// unshare/home-only fallbacks. These tests are pure command/profile builders
// plus one live env-scrub check; the live kernel probes stay capability-gated
// in v038.test.js because CI runners may disable user namespaces.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  bwrapPrefix, detectBubblewrap, detectMacSandbox, macSandboxProfile,
  makeSandboxContext, renderSandboxStatus,
} from '../src/tools/sandbox.js';
import { createTestTool } from '../src/tools/testrunner.js';

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-sbx-backend-'));
}

test('detectMacSandbox: probe success, failure and non-macOS are named honestly', () => {
  assert.deepEqual(detectMacSandbox({ platform: 'linux' }), {
    ok: false,
    kind: 'none',
    detail: 'sandbox-exec is macOS-only',
  });
  const ok = detectMacSandbox({ platform: 'darwin', run: () => ({ status: 0 }) });
  assert.equal(ok.ok, true);
  assert.equal(ok.kind, 'sandbox-exec');
  const no = detectMacSandbox({ platform: 'darwin', run: () => ({ status: 1 }) });
  assert.equal(no.ok, false);
  assert.match(no.detail, /sandbox-exec unusable here \(exit 1\)/);
});

test('bwrapPrefix: namespaces, no network, empty tmp/home, dropped caps, workspace bound', () => {
  const p = bwrapPrefix({ root: '/work/main', cwd: '/work/main/src', home: '/work/main/.buddy/sandbox/home' });
  assert.match(p, /^bwrap /);
  assert.match(p, /--unshare-net/);
  assert.match(p, /--unshare-pid/);
  assert.match(p, /--new-session/);
  assert.match(p, /--cap-drop ALL/);
  assert.match(p, /--tmpfs \/tmp/);
  assert.match(p, /--tmpfs \/home/);
  assert.match(p, /--tmpfs \/root/);
  assert.match(p, /--ro-bind \/ \//);
  assert.match(p, /--bind '\/work\/main' '\/work\/main'/);
  assert.match(p, /--chdir '\/work\/main\/src'/);
  assert.ok(p.endsWith(' --'));
});

const BWRAP = detectBubblewrap();
test('bwrap live: workspace writable, host write blocked, network off, HOME hidden', {
  skip: BWRAP.ok ? false : `bwrap unavailable: ${BWRAP.detail}`,
}, () => {
  const root = tmpRoot();
  const home = path.join(root, '.buddy', 'sandbox', 'home');
  fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(root, 'sub', 'in.txt'), 'hello\n');
  // A probe file rather than a -e one-liner: quoting through two shells is
  // fragile, and the exit code is the evidence.
  fs.writeFileSync(path.join(root, 'netprobe.js'), [
    "const s = require('net').connect(80, '1.1.1.1');",
    "s.on('connect', () => process.exit(9));", // 9 = egress reached the network
    "s.on('error', () => process.exit(0));",   // expected: no route
    "setTimeout(() => process.exit(0), 1500);",
  ].join('\n'));
  const prefix = bwrapPrefix({ root, cwd: root, home, mode: 'workspace-write' });
  const script = [
    'echo inside > made.txt',
    'cat sub/in.txt',
    '(echo nope > /etc/buddy-sbx-escape 2>/dev/null && echo ESCAPED || echo host-write-blocked)',
    '(node netprobe.js; echo "net-probe-exit=$?")',
    '(ls -A /home 2>/dev/null | grep -q . && echo HOME-VISIBLE || echo home-hidden)',
  ].join('; ');
  const r = spawnSync(`${prefix} sh -c '${script.replace(/'/g, `'\\''`)}'`, {
    cwd: root,
    encoding: 'utf8',
    timeout: 20000,
    shell: true, // the prefix is a command line, not an executable path
    env: { PATH: process.env.PATH, HOME: home, LANG: 'C.UTF-8' },
  });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /hello/);
  assert.match(r.stdout, /host-write-blocked/);
  assert.match(r.stdout, /net-probe-exit=0/, `network must be unreachable inside the namespace — status=${r.status} stdout=${JSON.stringify(r.stdout)} stderr=${JSON.stringify(r.stderr)}`);
  assert.match(r.stdout, /home-hidden/);
  assert.equal(fs.readFileSync(path.join(root, 'made.txt'), 'utf8').trim(), 'inside');
});

test('macSandboxProfile: denies network and writes, allows only workspace/temp/home', () => {
  const profile = macSandboxProfile({
    root: '/Users/me/proj',
    home: '/Users/me/proj/.buddy/sandbox/home',
    hostHome: '/Users/me',
  });
  assert.match(profile, /\(deny network\*\)/);
  assert.match(profile, /\(deny file-write\*\)/);
  assert.match(profile, /\(allow file-write\* \(subpath "\/Users\/me\/proj"\)\)/);
  assert.match(profile, /\(allow file-write\* \(subpath "\/Users\/me\/proj\/\.buddy\/sandbox\/home"\)\)/);
  assert.match(profile, /\(deny file-read\* \(subpath "\/Users\/me\/\.ssh"\)\)/);
  assert.match(profile, /\(deny file-read\* \(subpath "\/Users\/me\/\.aws"\)\)/);
  assert.match(profile, /\(deny file-read\* \(literal "\/Users\/me\/\.netrc"\)\)/);
});

test('macSandboxProfile: workspace-read does not grant workspace writes', () => {
  const profile = macSandboxProfile({
    root: '/Users/me/proj',
    home: '/Users/me/proj/.buddy/sandbox/home',
    mode: 'workspace-read',
    hostHome: '/Users/me',
  });
  assert.doesNotMatch(profile, /\(allow file-write\* \(subpath "\/Users\/me\/proj"\)\)/);
  assert.match(profile, /\(allow file-write\* \(subpath "\/Users\/me\/proj\/\.buddy\/sandbox\/home"\)\)/);
});

test('macSandboxProfile: extra roots are writable only when they are rw', () => {
  const profile = macSandboxProfile({
    root: '/work/main',
    home: '/work/main/.buddy/sandbox/home',
    roots: [{ path: '/work/rw', mode: 'rw' }, { path: '/work/ro', mode: 'ro' }],
    hostHome: '/home/me',
  });
  assert.match(profile, /\(allow file-write\* \(subpath "\/work\/rw"\)\)/);
  assert.doesNotMatch(profile, /\(allow file-write\* \(subpath "\/work\/ro"\)\)/);
});

test('makeSandboxContext: bwrap is selected first and reports real confinement', () => {
  const ctx = makeSandboxContext(tmpRoot(), {
    platform: 'linux',
    bwrapProbe: () => ({ status: 0 }),
    macProbe: () => ({ status: 1 }),
    mode: 'workspace-write',
  });
  assert.equal(ctx.backend, 'bwrap');
  assert.equal(ctx.capability.ok, true);
  assert.equal(ctx.fsRestricted, true);
  assert.equal(ctx.networkIsolated, true);
  const over = ctx.spawnOverrides();
  assert.match(over.prefix, /^bwrap /);
  assert.equal(over.filesystemRestricted, true);
  assert.equal(over.networkIsolated, true);
});

test('makeSandboxContext: macOS sandbox-exec writes a profile and uses it', () => {
  const root = tmpRoot();
  const ctx = makeSandboxContext(root, {
    platform: 'darwin',
    bwrapProbe: () => ({ status: 1 }),
    macProbe: () => ({ status: 0 }),
    mode: 'workspace-write',
  });
  assert.equal(ctx.backend, 'sandbox-exec');
  assert.equal(ctx.fsRestricted, true);
  assert.equal(ctx.networkIsolated, true);
  const over = ctx.spawnOverrides();
  assert.match(over.prefix, /^sandbox-exec -f '/);
  assert.equal(over.filesystemRestricted, true);
  const profile = fs.readFileSync(path.join(root, '.buddy', 'sandbox', 'sandbox.sb'), 'utf8');
  assert.match(profile, /\(deny network\*\)/);
  assert.match(profile, /\(deny file-write\*\)/);
  assert.match(renderSandboxStatus(ctx), /sandbox-exec deny network/);
});

test('makeSandboxContext: unshare probe remains the fallback contract', () => {
  const ctx = makeSandboxContext(tmpRoot(), { platform: 'linux', probe: () => ({ status: 0 }), mode: 'workspace-write' });
  assert.equal(ctx.backend, 'unshare');
  assert.equal(ctx.fsRestricted, false);
  assert.equal(ctx.networkIsolated, true);
  assert.equal(ctx.spawnOverrides().prefix, 'unshare -rn');
  assert.match(renderSandboxStatus(ctx), /filesystem NOT confined/);
});

test('sandboxed test runner does not inherit the parent environment', async () => {
  const root = tmpRoot();
  fs.mkdirSync(path.join(root, 'test'), { recursive: true });
  fs.writeFileSync(path.join(root, 'test', 'env.test.js'), [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "test('secret is absent', () => assert.equal(process.env.BUDDY_SANDBOX_SECRET, undefined));",
  ].join('\n'));
  const old = process.env.BUDDY_SANDBOX_SECRET;
  process.env.BUDDY_SANDBOX_SECRET = 'should-not-leak';
  try {
    const sandbox = {
      spawnOverrides: () => ({
        env: { HOME: path.join(root, '.buddy', 'sandbox', 'home'), SANDBOX: '1' },
        prefix: null,
        mode: 'workspace-write',
        filesystemRestricted: false,
        networkIsolated: false,
      }),
    };
    const tool = createTestTool({ root, sandbox });
    const out = await tool.run({});
    assert.match(out, /pass 1|1 passing|ok 1/i, out);
    assert.match(out, /secret is absent/, out);
  } finally {
    if (old === undefined) delete process.env.BUDDY_SANDBOX_SECRET;
    else process.env.BUDDY_SANDBOX_SECRET = old;
  }
});
