// Linux-only, opt-in offline verifier. Not a sandbox for the OpenHands worker.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { isSecretPath } from '../tools/local.js';
import { isAgentDeniedPath } from '../harness/scaffold.js';

const MAX_FILES = 20000, MAX_FILE = 20 * 1024 * 1024, MAX_TOTAL = 256 * 1024 * 1024;
const HAS_NOFOLLOW = typeof fs.constants.O_NOFOLLOW === 'number';

/** Git reports --show-toplevel with POSIX separators and sometimes an 8.3
 *  short name; fs.realpathSync returns the native long form. Compare canonical
 *  paths so the root check holds on every platform. */
const canonical = (p) => {
  try { return fs.realpathSync.native(p); } catch { try { return fs.realpathSync(p); } catch { return path.resolve(p); } }
};
const samePath = (a, b) => {
  const norm = (p) => { const r = canonical(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
  return norm(a) === norm(b);
};

// Probe before invoking a worker; the real check repeats all namespace setup.
export function probeOfflineVerification() {
  if (process.platform !== 'linux') return { ok: false, reason: 'offline verification requires Linux' };
  const args = ['--as=2147483648:2147483648', '--fsize=67108864:67108864', '--nofile=256:256', '--', 'bwrap', '--unshare-user', '--unshare-all', '--disable-userns', '--cap-drop', 'ALL', '--die-with-parent', '--ro-bind', '/usr', '/usr', '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64', '--proc', '/proc', '--dev', '/dev', '--size', '67108864', '--tmpfs', '/tmp', '--clearenv', '--', '/bin/true'];
  const p = spawnSync('prlimit', args, { env: { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8' }, timeout: 10000, encoding: 'utf8', maxBuffer: 4096, stdio: ['ignore','pipe','pipe'] });
  return p.status === 0 ? { ok: true } : { ok: false, reason: `offline verification sandbox unavailable: ${String(p.error?.code || p.stderr || `exit ${p.status}`).trim().slice(0, 300)}` };
}

// Snapshot tracked + nonignored untracked files only. Deliberately rejects
// symlinks and nested metadata, rather than following paths outside the tree.
export function copyVerificationSnapshot(root, dest) {
  const top = fs.realpathSync(root);
  const gitTop = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: top, encoding: 'utf8', timeout: 15000 }).trim();
  if (!samePath(gitTop, top)) throw new Error('verification requires the Git repository root');
  const names = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: top, timeout: 15000, maxBuffer: 8 * 1024 * 1024 }).toString('utf8').split('\0').filter(Boolean);
  const unique = [...new Set(names)]; if (unique.length > MAX_FILES) throw new Error('verification snapshot has too many files');
  let total = 0, copied = 0;
  for (const name of unique) {
    const parts = name.split('/');
    if (parts.some(p => !p || p === '.' || p === '..' || p === '.git' || p === '.buddy') || isSecretPath(name) || isAgentDeniedPath(name)) throw new Error(`protected or unsafe verification snapshot path: ${JSON.stringify(name)}`);
    let parent = top;
    for (const part of parts.slice(0, -1)) {
      parent = path.join(parent, part);
      let st; try { st = fs.lstatSync(parent); } catch (e) { if (e.code === 'ENOENT') { parent = null; break; } throw e; }
      if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('verification snapshot contains symlink or non-directory parent');
    }
    if (parent === null) continue; // deleted tracked file
    const source = path.join(parent, parts.at(-1)); let fd;
    // Windows has no O_NOFOLLOW, so the flag alone would silently follow a
    // link out of the tree. Refuse the link explicitly instead. (A writer can
    // still swap the file between lstat and open there; POSIX closes that.)
    if (!HAS_NOFOLLOW) {
      let lst; try { lst = fs.lstatSync(source); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
      if (lst.isSymbolicLink()) throw new Error(`verification snapshot contains symlink: ${JSON.stringify(name)}`);
    }
    try { fd = fs.openSync(source, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)); }
    catch (e) { if (e.code === 'ENOENT') continue; throw new Error(`cannot safely read verification file ${JSON.stringify(name)}: ${e.code || 'error'}`); }
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.size > MAX_FILE) throw new Error(`unsupported or oversized verification file: ${JSON.stringify(name)}`);
      total += st.size; if (total > MAX_TOTAL) throw new Error('verification snapshot exceeds size limit');
      // A concurrent writer growing a file cannot force an unbounded read.
      const buffer = Buffer.alloc(st.size); let n = 0;
      while (n < buffer.length) { const read = fs.readSync(fd, buffer, n, buffer.length - n, n); if (!read) throw new Error('verification file changed while copying'); n += read; }
      const after = fs.fstatSync(fd);
      if (after.size !== st.size || after.mtimeMs !== st.mtimeMs || after.ctimeMs !== st.ctimeMs) throw new Error('verification file changed while copying');
      const target = path.join(dest, ...parts); fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      fs.writeFileSync(target, buffer, { flag: 'wx', mode: st.mode & 0o111 ? 0o700 : 0o600 }); copied++;
    } finally { fs.closeSync(fd); }
  }
  return { files: copied, bytes: total };
}

export async function runIsolatedVerification(root, command, { timeoutMs = 300000, signal } = {}) {
  if (process.platform !== 'linux') return { ok: false, exitCode: null, reason: 'offline verification requires Linux bubblewrap', tail: '' };
  if (signal?.aborted) return { ok: false, exitCode: null, reason: 'aborted', tail: '' };
  if (typeof command !== 'string' || !command.trim()) return { ok: false, exitCode: null, reason: 'verification command required', tail: '' };
  const started = Date.now(); let temp;
  try {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-verify-')); fs.chmodSync(temp, 0o700);
    const workspace = path.join(temp, 'workspace'); fs.mkdirSync(workspace, { mode: 0o700 });
    const snapshot = copyVerificationSnapshot(root, workspace);
    if (signal?.aborted) return { ok: false, exitCode: null, reason: 'aborted', tail: '' };
    // Only /usr is shared read-only, and the copied workspace is the only
    // writable host mount. No home, credentials, network or inherited env.
    const args = ['--unshare-user', '--unshare-all', '--disable-userns', '--cap-drop', 'ALL', '--die-with-parent',
      '--ro-bind', '/usr', '/usr', '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64',
      '--proc', '/proc', '--dev', '/dev', '--size', '67108864', '--tmpfs', '/tmp', '--dir', '/tmp/home',
      '--bind', workspace, '/workspace', '--chdir', '/workspace', '--clearenv',
      '--setenv', 'PATH', '/usr/local/bin:/usr/bin:/bin', '--setenv', 'HOME', '/tmp/home', '--setenv', 'TMPDIR', '/tmp', '--setenv', 'LANG', 'C.UTF-8',
      '--', '/bin/sh', '-c', command];
    return await new Promise((resolve) => {
      let child, timer, stopped = false, timedOut = false, output = '', done = false;
      const finish = (result) => { if (done) return; done = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); resolve({ ...result, tail: output.slice(-1600), durationMs: Date.now()-started, snapshot }); };
      const kill = () => { try { if (child?.pid) process.kill(-child.pid, 'SIGKILL'); } catch {} };
      const abort = () => { stopped = true; kill(); };
      try {
        // Hard limits bound each process; no cgroup-wide CPU/memory/disk quota.
        child = spawn('prlimit', ['--as=2147483648:2147483648', '--fsize=67108864:67108864', '--nofile=256:256', '--', 'bwrap', ...args], { stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8' } });
      } catch (e) { return finish({ ok: false, exitCode: null, reason: `sandbox launch failed: ${e.code || 'error'}` }); }
      signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort();
      timer = setTimeout(() => { timedOut = true; kill(); }, Math.max(1000, Math.min(600000, Number(timeoutMs) || 300000)));
      const receive = (buf) => { output = (output + buf.toString()).slice(-1600); };
      child.stdout.on('data', receive); child.stderr.on('data', receive);
      child.on('error', e => finish({ ok: false, exitCode: null, reason: `sandbox launch failed: ${e.code || 'error'}` }));
      child.on('close', code => finish({ ok: code === 0 && !stopped && !timedOut, exitCode: code, aborted: stopped, timedOut, ...(!code || stopped || timedOut ? {} : { reason: 'isolated verification or sandbox setup failed' }) }));
    });
  } catch (e) { return { ok: false, exitCode: null, reason: `verification snapshot failed: ${String(e.message || e).slice(0, 300)}`, tail: '', durationMs: Date.now()-started }; }
  finally { if (temp) try { fs.rmSync(temp, { recursive: true, force: true }); } catch {} }
}
