// Opt-in local checkpoint: detect changed tracked/untracked evidence before
// resume, atomic replacement + exclusive lock. Not an OS security boundary.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { collectEvidence } from '../workers/evidence.js';

export function workspaceFingerprint(root) {
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', timeout: 10000 }).trim();
  let evidence;
  try { evidence = collectEvidence(root); }
  catch (e) { if (e.message !== 'no changes found; cannot verify coding work') throw e; evidence = { files: [], diff: '' }; }
  return crypto.createHash('sha256').update(JSON.stringify({ head, files: evidence.files, diff: evidence.diff })).digest('hex');
}
function validTickets(tickets) {
  if (!Array.isArray(tickets) || tickets.length < 1 || tickets.length > 6) return false;
  const seen = new Set();
  for (const t of tickets) {
    if (!t || typeof t.id !== 'string' || !/^[a-zA-Z0-9_-]{1,32}$/.test(t.id) || seen.has(t.id) || typeof t.title !== 'string' || !t.title.trim() || t.title.length > 500 || typeof t.acceptance !== 'string' || !t.acceptance.trim() || t.acceptance.length > 1200 || !Array.isArray(t.depends_on) || t.depends_on.some((id) => typeof id !== 'string' || !seen.has(id)) || !['pending', 'working', 'approved', 'blocked'].includes(t.status) || !Number.isInteger(t.attempts) || t.attempts < 0 || t.attempts > 1000) return false;
    seen.add(t.id);
  }
  return true;
}
export function openSupervisorStore(root, { task, verifyCmd, profile = '', resume = false } = {}) {
  const dir = path.join(root, '.buddy');
  if (fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink()) throw new Error('unsafe supervisor state directory');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'supervisor-run.json'), lock = path.join(dir, 'supervisor-run.lock');
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) throw new Error('unsafe supervisor state file');
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); } catch (e) { if (e.code === 'EEXIST') throw new Error('supervisor state is locked; verify the previous process is stopped before removing the lock'); throw e; }
  let closed = false;
  const close = () => { if (closed) return; closed = true; fs.closeSync(fd); fs.unlinkSync(lock); };
  try {
    let saved = null;
    if (resume) {
      if (fs.statSync(file).size > 256000) throw new Error('saved checkpoint is too large');
      saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (saved.version !== 1 || saved.root !== fs.realpathSync(root) || saved.task !== task || saved.verifyCmd !== verifyCmd || saved.profile !== profile || !validTickets(saved.tickets)) throw new Error('saved plan does not match this workspace, task, and verification command');
      if (workspaceFingerprint(root) !== saved.fingerprint) throw new Error('workspace differs from the saved checkpoint; refusing resume');
      // A resume is explicit operator intent to retry only unfinished tickets.
      for (const t of saved.tickets) if (t.status !== 'approved') { t.status = 'pending'; delete t.reason; }
    } else if (fs.existsSync(file)) throw new Error('supervisor checkpoint already exists; resume it or archive it before starting a new run');
    return {
      saved,
      save(tickets) {
        if (!validTickets(tickets)) throw new Error('invalid ticket state; checkpoint refused');
        const data = { version: 1, root: fs.realpathSync(root), task, verifyCmd, profile, fingerprint: workspaceFingerprint(root), tickets, savedAt: new Date().toISOString() };
        const temp = `${file}.${crypto.randomUUID()}.tmp`;
        try { fs.writeFileSync(temp, JSON.stringify(data, null, 2), { flag: 'wx', mode: 0o600 }); fs.renameSync(temp, file); }
        finally { try { fs.unlinkSync(temp); } catch {} }
      }, close, file,
    };
  } catch (e) { close(); throw e; }
}
