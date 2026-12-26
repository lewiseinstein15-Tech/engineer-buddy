// Building block for a future isolated worker. Does not launch a worker.
// Promotion supports one reviewed UTF-8 file and rejects unsupported cases.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { TextDecoder } from 'node:util';
import { copyVerificationSnapshot } from './isolated-verify.js';
import { isSecretPath } from '../tools/local.js';
import { isAgentDeniedPath } from '../harness/scaffold.js';

const MAX_FILES = 20000, MAX_BYTES = 256 * 1024 * 1024, MAX_CHANGE = 12000;
const hash = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
function permitted(name) {
  return name.length <= 1000 && !/[\x00-\x1f\x7f-\x9f\\]/.test(name) && !path.isAbsolute(name) && name.split('/').every(s => s && s !== '.' && s !== '..' && s !== '.git' && s !== '.buddy') && !isSecretPath(name) && !isAgentDeniedPath(name);
}
function scan(root) {
  const files = new Map(); let total = 0, entries = 0;
  function walk(dir, rel = '') {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      if (++entries > MAX_FILES) throw new Error('staged workspace has too many entries');
      const name = rel ? `${rel}/${item.name}` : item.name;
      if (!permitted(name)) throw new Error(`protected or unsafe staged path: ${JSON.stringify(name)}`);
      const abs = path.join(dir, item.name); const st = fs.lstatSync(abs);
      if (st.isSymbolicLink()) throw new Error(`symlink in staged workspace: ${JSON.stringify(name)}`);
      if (st.isDirectory()) { walk(abs, name); continue; }
      if (!st.isFile() || st.size > 20 * 1024 * 1024) throw new Error(`unsupported staged entry: ${JSON.stringify(name)}`);
      total += st.size; if (total > MAX_BYTES) throw new Error('staged workspace exceeds size limit');
      const fd = fs.openSync(abs, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      try {
        const stat = fs.fstatSync(fd); if (!stat.isFile() || stat.size !== st.size) throw new Error('staged file changed while inspecting');
        const buf = Buffer.alloc(stat.size); let at = 0;
        while (at < buf.length) { const n = fs.readSync(fd, buf, at, buf.length - at, at); if (!n) throw new Error('staged file changed while inspecting'); at += n; }
        const end = fs.fstatSync(fd); if (end.size !== stat.size || end.mtimeMs !== stat.mtimeMs || end.ctimeMs !== stat.ctimeMs) throw new Error('staged file changed while inspecting');
        files.set(name, { hash: hash(buf), bytes: stat.size, executable: Boolean(stat.mode & 0o111) });
      } finally { fs.closeSync(fd); }
    }
  }
  walk(root); return files;
}
function readText(root, name) {
  const file = path.join(root, ...name.split('/'));
  const st = fs.lstatSync(file);
  if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_CHANGE) throw new Error('changed file is not small regular text');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd); if (!stat.isFile() || stat.size > MAX_CHANGE) throw new Error('changed file is not small regular text');
    const data = Buffer.alloc(stat.size); let at = 0;
    while (at < data.length) { const n = fs.readSync(fd, data, at, data.length - at, at); if (!n) throw new Error('changed file was modified while reading'); at += n; }
    const end = fs.fstatSync(fd); if (end.size !== stat.size || end.mtimeMs !== stat.mtimeMs || end.ctimeMs !== stat.ctimeMs) throw new Error('changed file was modified while reading');
    if (data.includes(0)) throw new Error('binary changes cannot be promoted');
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(data), data, executable: Boolean(stat.mode & 0o111) };
  } finally { fs.closeSync(fd); }
}
function noSymlinkParents(root, name) {
  let dir = root;
  for (const part of name.split('/').slice(0, -1)) {
    dir = path.join(dir, part); const st = fs.lstatSync(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('unsafe promotion directory');
  }
}

export function createStagedWorkspace(root) {
  const source = fs.realpathSync(root), temp = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-stage-'));
  fs.chmodSync(temp, 0o700); const workspace = path.join(temp, 'workspace'); fs.mkdirSync(workspace, { mode: 0o700 });
  try {
    copyVerificationSnapshot(source, workspace); const baseline = scan(workspace); let closed = false;
    const assertOpen = () => { if (closed) throw new Error('staged workspace is closed'); };
    return {
      workspace,
      // Caller must stop all sandbox processes before inspection/promotion.
      inspect() {
        assertOpen(); const current = scan(workspace); const changes = [];
        for (const name of new Set([...baseline.keys(), ...current.keys()])) {
          const old = baseline.get(name), now = current.get(name);
          if (!now) throw new Error('staged deletion is not supported');
          if (old && old.executable !== now.executable) throw new Error('staged executable-bit changes are not supported');
          if (!old || old.hash !== now.hash) changes.push(name);
        }
        if (changes.length !== 1) throw new Error('promotion requires exactly one changed file');
        const name = changes[0]; noSymlinkParents(source, name);
        const after = readText(workspace, name); if (hash(after.data) !== current.get(name).hash) throw new Error('staged file changed during inspection');
        let before = null; const original = baseline.get(name);
        if (original) {
          before = readText(source, name);
          if (hash(before.data) !== original.hash || before.executable !== original.executable) throw new Error('checkout changed since snapshot');
        } else if (fs.existsSync(path.join(source, ...name.split('/'))) || (() => { try { return fs.lstatSync(path.join(source, ...name.split('/'))).isSymbolicLink(); } catch (e) { if (e.code === 'ENOENT') return false; throw e; } })()) throw new Error('checkout gained a conflicting file');
        return { path: name, before: before?.text ?? null, after: after.text, executable: after.executable };
      },
      async promote(approve) {
        assertOpen(); if (typeof approve !== 'function') throw new Error('explicit promotion approval is required');
        const preview = this.inspect();
        let allowed = false; try { allowed = (await approve(preview)) === true; } catch {}
        if (!allowed) return { ok: false, reason: 'promotion denied' };
        const checked = this.inspect(); if (JSON.stringify(preview) !== JSON.stringify(checked)) throw new Error('staged changes changed after approval');
        const target = path.join(source, ...preview.path.split('/')); const parent = path.dirname(target);
        const tempFile = path.join(parent, `.buddy-promote-${crypto.randomUUID()}`); let published = false;
        try {
          fs.writeFileSync(tempFile, preview.after, { flag: 'wx', mode: preview.executable ? 0o755 : 0o644 });
          noSymlinkParents(source, preview.path);
          // Revalidate immediately before the atomic single-file replacement.
          const current = this.inspect(); if (JSON.stringify(preview) !== JSON.stringify(current)) throw new Error('checkout or staged changes changed after approval');
          if (preview.before === null) { fs.linkSync(tempFile, target); fs.unlinkSync(tempFile); } else fs.renameSync(tempFile, target);
          published = true; return { ok: true, path: preview.path };
        } finally { if (!published) try { fs.unlinkSync(tempFile); } catch {} }
      },
      close() { if (!closed) { closed = true; fs.rmSync(temp, { recursive: true, force: true }); } },
    };
  } catch (e) { fs.rmSync(temp, { recursive: true, force: true }); throw e; }
}
