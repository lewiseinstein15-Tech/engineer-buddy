// sandbox.js — policy for model-driven child processes.
//
// Modes: off · workspace-read · workspace-write · danger-full-access.
//
// Backends, strongest first:
//   bwrap        Linux — filesystem write confinement + no network + PID/IPC
//                isolation. Host is read-only; workspace/extra roots are
//                re-bound by mode; HOME is an empty sandbox directory.
//   sandbox-exec macOS — SBPL profile denies network and writes outside the
//                workspace/temp; host secrets are hidden from reads.
//   unshare      Linux fallback — network namespace only; HOME is restricted,
//                but filesystem writes are NOT confined (reported honestly).
//   home-only    no kernel boundary — restricted HOME only; the status and
//                self-audit say so. Windows currently lands here because
//                there is no dependency-free native filesystem sandbox.
//
// danger-full-access is explicit and never silent.
//
// What sandbox does NOT cover (said out loud, not buried): the approval-gated
// tools (fs_write, git_write, http, web_*) have their own gates and policy
// paths; the user's own `!` shell passthrough is deliberately NEVER sandboxed
// (the human typed it); LSP and MCP servers are host child processes. For a
// hard boundary the docs ship a docker/podman profile — containers remain the
// strongest option; this is the zero-dep everyday boundary.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const UNSHARE_PREFIX = 'unshare -rn';
const MAC_PROFILE = 'sandbox.sb';

export const SANDBOX_MODES = ['off', 'workspace-read', 'workspace-write', 'danger-full-access'];

/** Accept the old boolean setting as well as the explicit policy names. */
export function normalizeSandboxMode(value) {
  if (value === true || value === 'on') return 'workspace-write';
  if (value === false || value === null || value === undefined || value === '' || value === 'off') return 'off';
  const v = String(value).trim().toLowerCase();
  if (['workspace-read', 'read-only', 'readonly', 'ro'].includes(v)) return 'workspace-read';
  if (['workspace-write', 'read-write', 'readwrite', 'rw'].includes(v)) return 'workspace-write';
  if (['danger-full-access', 'danger', 'full', 'full-access'].includes(v)) return 'danger-full-access';
  return null;
}

/** The persisted setting → a mode; junk degrades to off with a named note. */
export function resolveSandboxMode(value) {
  return normalizeSandboxMode(value) || 'off';
}

/** Shell prefix that turns the network off. Linux-only; null elsewhere. */
export function sandboxPrefix(platform = process.platform) {
  return platform === 'linux' ? UNSHARE_PREFIX : null;
}

/**
 * Environment for a sandboxed run: HOME swapped to an empty sandbox dir so
 * dotfile secrets (~/.ssh, ~/.aws, ~/.netrc, ~/.gitcredentials) are absent.
 * Everything else the base spawn env already carries is preserved.
 * @returns {{HOME: string, SANDBOX: string}} overrides merged over the base env
 */
export function sandboxEnvOverrides(sandboxHome) {
  return { HOME: sandboxHome, SANDBOX: '1' };
}

/**
 * Probe whether THIS machine can actually run the namespace sandbox:
 * `unshare -rn true` must exit 0. Unprivileged user namespaces are a kernel
 * setting on some distros — probing beats assuming. The runner is injectable
 * for tests.
 * @param {{run?: (cmd: string) => {status: number|null, error?: object}}} opts
 * @returns {{ok: boolean, kind: 'unshare'|'none', detail: string}}
 */
export function detectSandboxCapability({ run, platform = process.platform } = {}) {
  if (platform !== 'linux') {
    return { ok: false, kind: 'none', detail: `namespace sandbox is Linux-only (this is ${platform}) — restricted HOME still applies` };
  }
  const runner = run || ((cmd) => {
    try {
      return spawnSync(cmd, { shell: true, timeout: 5000 });
    } catch (e) {
      return { status: null, error: e };
    }
  });
  let r;
  try {
    r = runner(`${UNSHARE_PREFIX} true`);
  } catch (e) {
    return { ok: false, kind: 'none', detail: `probe failed: ${e.message}` };
  }
  if (r && r.status === 0) return { ok: true, kind: 'unshare', detail: 'unshare -rn verified on this machine' };
  const why = r && r.error ? r.error.message : r && r.status != null ? `exit ${r.status}` : 'no result';
  return { ok: false, kind: 'none', detail: `unshare -rn unusable here (${why}) — user namespaces may be disabled; restricted HOME still applies` };
}

/** Probe bubblewrap — the stronger, filesystem-confining backend. It is not a
 *  dependency: absent means we fall back to unshare (network only) and say so. */
export function detectBubblewrap({ run, platform = process.platform } = {}) {
  if (platform !== 'linux') return { ok: false, kind: 'none', detail: 'bubblewrap is Linux-only' };
  const runner = run || ((cmd) => {
    try { return spawnSync(cmd, { shell: true, timeout: 5000 }); } catch (e) { return { status: null, error: e }; }
  });
  let r;
  try {
    r = runner('bwrap --unshare-net --unshare-pid --ro-bind / / --dev /dev --proc /proc true');
  } catch (e) {
    return { ok: false, kind: 'none', detail: `bwrap probe failed: ${e.message}` };
  }
  if (r && r.status === 0) return { ok: true, kind: 'bwrap', detail: 'bubblewrap verified: read-only host, writable workspace, no network' };
  const why = r && r.error ? r.error.message : r && r.status != null ? `exit ${r.status}` : 'no result';
  return { ok: false, kind: 'none', detail: `bwrap unusable here (${why})` };
}

/** Probe macOS `sandbox-exec` with a minimal valid profile. */
export function detectMacSandbox({ run, platform = process.platform } = {}) {
  if (platform !== 'darwin') return { ok: false, kind: 'none', detail: 'sandbox-exec is macOS-only' };
  const runner = run || ((cmd) => {
    try { return spawnSync(cmd, { shell: true, timeout: 5000 }); } catch (e) { return { status: null, error: e }; }
  });
  let r;
  try {
    r = runner(`sandbox-exec -p '(version 1)(allow default)' true`);
  } catch (e) {
    return { ok: false, kind: 'none', detail: `sandbox-exec probe failed: ${e.message}` };
  }
  if (r && r.status === 0) return { ok: true, kind: 'sandbox-exec', detail: 'sandbox-exec verified: network and write profile enforceable' };
  const why = r && r.error ? r.error.message : r && r.status != null ? `exit ${r.status}` : 'no result';
  return { ok: false, kind: 'none', detail: `sandbox-exec unusable here (${why})` };
}

const shQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** bwrapPrefix and macSandboxProfile emit POSIX artifacts (a Linux command
 *  line, a macOS SBPL profile), so their paths must be POSIX-shaped even when
 *  the module is loaded on Windows — path.resolve would emit C:\\... there. */
const posixResolve = (p) => path.posix.resolve(String(p).replace(/\\/g, '/'));
const posixJoin = (...parts) => path.posix.join(...parts.map((x) => String(x).replace(/\\/g, '/')));
const sbplQuote = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** Build a bubblewrap command prefix. The host is mounted read-only; the
 *  workspace root and each mounted root are re-bound with their own mode.
 *  `--unshare-all`-equivalent namespaces, a fresh session, dropped caps, and
 *  empty /tmp make the boundary useful without a container daemon. */
export function bwrapPrefix({ root, cwd = root, home, roots = [], mode = 'workspace-write' } = {}) {
  const binds = [];
  const seen = new Set();
  const readOnly = mode === 'workspace-read';
  for (const r of [{ path: root, mode: readOnly ? 'ro' : 'rw' }, ...roots]) {
    if (!r?.path) continue;
    const abs = posixResolve(r.path);
    if (seen.has(abs)) continue;
    seen.add(abs);
    const bindMode = readOnly ? 'ro' : r.mode;
    binds.push(`${bindMode === 'ro' ? '--ro-bind' : '--bind'} ${shQuote(abs)} ${shQuote(abs)}`);
  }
  if (home) {
    const absHome = posixResolve(home);
    if (!seen.has(absHome)) binds.push(`--bind ${shQuote(absHome)} ${shQuote(absHome)}`);
  }
  return [
    'bwrap --die-with-parent --unshare-net --unshare-pid --unshare-ipc --unshare-uts --unshare-cgroup --new-session --cap-drop ALL',
    '--ro-bind / / --dev /dev --proc /proc --tmpfs /tmp --tmpfs /home --tmpfs /root --tmpfs /run/user',
    ...binds,
    `--chdir ${shQuote(posixResolve(cwd || root))}`,
    '--',
  ].join(' ');
}

/** macOS SBPL profile: network denied; writes only under the workspace,
 *  mounted roots, sandbox HOME and OS temp dirs; common credential dirs are
 *  read-denied unless they sit inside the workspace. */
export function macSandboxProfile({ root, home, roots = [], mode = 'workspace-write', hostHome = os.homedir() } = {}) {
  const readOnly = mode === 'workspace-read';
  const writePaths = [home, '/tmp', '/private/tmp', '/var/tmp', '/dev', '/private/var/folders'].filter(Boolean);
  if (!readOnly) writePaths.unshift(root);
  for (const r of roots) {
    if (!r?.path) continue;
    const abs = posixResolve(r.path);
    if (!readOnly && r.mode !== 'ro') writePaths.push(abs);
  }
  const outsideWorkspace = (p) => root && !posixResolve(root).startsWith(`${posixResolve(p)}/`) && posixResolve(root) !== posixResolve(p);
  const secretDirs = ['.ssh', '.aws', '.gnupg', '.azure', '.kube', '.docker', '.config/gcloud']
    .map((p) => posixJoin(hostHome, p))
    .filter(outsideWorkspace);
  const secretFiles = ['.netrc', '.git-credentials']
    .map((p) => posixJoin(hostHome, p))
    .filter(outsideWorkspace);
  return [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
    '(deny file-write*)',
    ...writePaths.map((p) => `(allow file-write* (subpath ${sbplQuote(posixResolve(p))}))`),
    ...secretDirs.map((p) => `(deny file-read* (subpath ${sbplQuote(p)}))`),
    ...secretFiles.map((p) => `(deny file-read* (literal ${sbplQuote(p)}))`),
  ].join('\n');
}

/** Write the macOS profile beside the sandbox HOME and return its path. */
export function ensureMacSandboxProfile(root, opts = {}) {
  const dir = path.join(root, '.buddy', 'sandbox');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, MAC_PROFILE);
  writeFileSync(file, `${macSandboxProfile({ root, ...opts })}\n`, 'utf8');
  return file;
}

/** Create (once) and return the sandbox HOME for a project root. */
export function ensureSandboxHome(root) {
  const home = path.join(root, '.buddy', 'sandbox', 'home');
  mkdirSync(home, { recursive: true });
  return home;
}

/** Choose the strongest backend this machine can actually run. */
function selectSandboxBackend({ platform, probe, bwrapProbe, macProbe }) {
  if (probe) {
    // Tests inject the unshare probe; never silently upgrade to another
    // backend behind their back.
    const cap = detectSandboxCapability({ platform, run: probe });
    return cap.ok
      ? { backend: 'unshare', capability: cap, fsRestricted: false, networkIsolated: true }
      : { backend: 'home-only', capability: cap, fsRestricted: false, networkIsolated: false };
  }
  const bwrap = detectBubblewrap({ platform, ...(bwrapProbe ? { run: bwrapProbe } : {}) });
  if (bwrap.ok) return { backend: 'bwrap', capability: bwrap, fsRestricted: true, networkIsolated: true };
  const mac = detectMacSandbox({ platform, ...(macProbe ? { run: macProbe } : {}) });
  if (mac.ok) return { backend: 'sandbox-exec', capability: mac, fsRestricted: true, networkIsolated: true };
  const cap = detectSandboxCapability({ platform });
  if (cap.ok) return { backend: 'unshare', capability: cap, fsRestricted: false, networkIsolated: true };
  // Keep the stronger backend's failure in the report: "bwrap installed but
  // user namespaces are off" is more actionable than the unshare symptom.
  if (bwrap.detail) cap.detail = `${cap.detail}; ${bwrap.detail}`;
  return { backend: 'home-only', capability: cap, fsRestricted: false, networkIsolated: false };
}

/**
 * The live sandbox context: one object, created at REPL startup (state read
 * from settings), threaded into buildLocalTools, mutated by /sandbox.
 * The bash tool reads `enabled` on every call — no rebuild needed.
 */
export function makeSandboxContext(root, { platform = process.platform, probe, bwrapProbe, macProbe, mode = 'off' } = {}) {
  const selected = selectSandboxBackend({ platform, probe, bwrapProbe, macProbe });
  const home = ensureSandboxHome(root);
  const ctx = {
    mode: resolveSandboxMode(mode),
    platform,
    root: path.resolve(root),
    home,
    capability: selected.capability,
    backend: selected.backend,
    fsRestricted: selected.fsRestricted,
    networkIsolated: selected.networkIsolated,
    bindRoots: [{ path: path.resolve(root), mode: 'rw' }],
    get enabled() {
      return this.mode === 'workspace-read' || this.mode === 'workspace-write';
    },
    set enabled(value) {
      this.mode = value ? 'workspace-write' : 'off';
    },
    /** Full spawn-time overrides for runBash, or null when sandbox cannot bind. */
    spawnOverrides(cwd = this.root) {
      if (!this.enabled) return null;
      if (this.backend === 'bwrap') {
        return {
          env: sandboxEnvOverrides(this.home),
          prefix: bwrapPrefix({ root: this.root, cwd, home: this.home, roots: this.bindRoots, mode: this.mode }),
          mode: this.mode,
          filesystemRestricted: true,
          networkIsolated: true,
        };
      }
      if (this.backend === 'sandbox-exec') {
        const profile = ensureMacSandboxProfile(this.root, {
          home: this.home,
          roots: this.bindRoots,
          mode: this.mode,
        });
        return {
          env: sandboxEnvOverrides(this.home),
          prefix: `sandbox-exec -f ${shQuote(profile)}`,
          mode: this.mode,
          filesystemRestricted: true,
          networkIsolated: true,
        };
      }
      return {
        env: sandboxEnvOverrides(this.home),
        prefix: this.backend === 'unshare' ? UNSHARE_PREFIX : null,
        mode: this.mode,
        filesystemRestricted: false,
        networkIsolated: this.backend === 'unshare',
      };
    },
  };
  return ctx;
}

/** /sandbox argument grammar: nothing | on | off | profile | a policy mode. */
export function parseSandboxArgs(args) {
  const a = String(args || '').trim().toLowerCase();
  if (!a) return { action: 'status' };
  if (a === 'on' || a === 'off' || a === 'profile') return { action: a };
  const mode = normalizeSandboxMode(a);
  if (mode) return { action: 'mode', mode };
  return { action: 'status', error: `unknown argument "${a}" — /sandbox · /sandbox on · /sandbox off · /sandbox workspace-read · /sandbox workspace-write · /sandbox danger-full-access · /sandbox profile` };
}

/** Status block for /sandbox and /status. */
export function renderSandboxStatus(ctx, { colored = (s) => s } = {}) {
  const lines = [];
  if (ctx.mode === 'danger-full-access') {
    lines.push(`  sandbox: ${colored('DANGER — full access')} — no filesystem or network confinement`);
    lines.push('  this mode is explicit; every model-driven command can write anywhere the user can');
    return lines.join('\n');
  }
  if (ctx.enabled) {
    const net = ctx.networkIsolated
      ? ctx.backend === 'bwrap'
        ? 'off (bwrap --unshare-net)'
        : ctx.backend === 'sandbox-exec'
          ? 'off (sandbox-exec deny network*)'
          : 'off (netns: unshare -rn)'
      : 'UNAVAILABLE — network NOT isolated';
    const fs = ctx.fsRestricted
      ? ctx.mode === 'workspace-read'
        ? 'filesystem confined: host and workspace read-only'
        : 'filesystem confined: host read-only, workspace writable'
      : 'filesystem NOT confined (HOME is still empty)';
    lines.push(`  sandbox: ${colored(`ON (${ctx.mode})`)} — bash network ${net}; ${fs}`);
    lines.push(`  backend: ${ctx.backend}${ctx.capability?.detail ? ` — ${ctx.capability.detail}` : ''}`);
    lines.push(`  HOME: ${ctx.home} (empty sandbox dir, secrets absent)`);
    if (!ctx.networkIsolated && ctx.capability?.detail) lines.push(`  ${ctx.capability.detail}`);
    if (!ctx.fsRestricted) {
      lines.push(ctx.platform === 'win32'
        ? '  Windows has no native filesystem backend in this release; use /sandbox profile (docker/podman) for a hard boundary'
        : '  for a real filesystem boundary install bubblewrap (bwrap) on Linux (and enable unprivileged user namespaces), or use /sandbox profile (docker/podman)');
    }
  } else {
    lines.push('  sandbox: off — bash runs with the usual blocklist + gates only (/sandbox on)');
  }
  return lines.join('\n');
}

/**
 * The strong option, documented in text: an actual container boundary.
 * Print via `/sandbox profile` — never auto-launched (zero-dep, keyless core
 * stays out of docker orchestration).
 */
export function dockerProfile({ root = '.', image = 'node:22-bookworm-slim' } = {}) {
  return [
    '  Strong option — run Buddy inside a container (hard boundary, not just namespaces):',
    '',
    '  docker:',
    `    docker run --rm -it --network none --read-only --cap-drop ALL \\`,
    `      --security-opt no-new-privileges --tmpfs /tmp:rw,exec \\`,
    `      -v ${root}:/work -w /work \\`,
    `      -e HOME=/tmp/sandbox-home \\`,
    `      ${image} \\`,
    `      node src/index.js`,
    '',
    '  podman (rootless by default):',
    `    podman run --rm -it --network none --read-only --cap-drop ALL \\`,
    `      --security-opt no-new-privileges --tmpfs /tmp:rw,exec \\`,
    `      -v ${root}:/work -w /work \\`,
    `      -e HOME=/tmp/sandbox-home \\`,
    `      ${image} \\`,
    `      node src/index.js`,
    '',
    '  Notes:',
    '    --network none = no interfaces at all (stronger than the netns sandbox, which keeps a DOWN loopback).',
    '    Mount ONLY the project (-v <root>:/work) — the host HOME never enters the container.',
    '    Brain gateways need network; run the container profile with ollama (offline fallback) or fetch tasks in a second, non-sandboxed session.',
    '    git_write push and web tools intentionally fail under --network none — that is the point of the boundary.',
  ].join('\n');
}
