import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isSecretPath } from '../tools/local.js';
import { isAgentDeniedPath } from '../harness/scaffold.js';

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

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', timeout: 15000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}
export function requireCleanGit(root) {
  const top = fs.realpathSync(git(root, ['rev-parse', '--show-toplevel']).trim());
  if (!samePath(top, root)) throw new Error('workspace must be the git repository root');
  if (git(root, ['status', '--porcelain', '--untracked-files=all']).trim()) throw new Error('supervisor requires a clean git checkout');
}
export function collectEvidence(root) {
  const changed = git(root, ['diff', '--name-only', '-z', 'HEAD', '--']).split('\0').filter(Boolean);
  const untracked = git(root, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean);
  const all = [...new Set([...changed, ...untracked])];
  if (all.length > 50) throw new Error('too many changed files for review');
  if (!all.length) throw new Error('no changes found; cannot verify coding work');
  for (const name of all) {
    if (isSecretPath(name) || isAgentDeniedPath(name)) throw new Error('protected file changed; manual review required');
    const abs = path.resolve(root, name), rel = path.relative(root, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('unsafe evidence path');
    if (fs.existsSync(abs)) {
      const real = fs.realpathSync(abs), rr = path.relative(fs.realpathSync(root), real);
      if (rr.startsWith('..') || path.isAbsolute(rr) || isSecretPath(rr) || isAgentDeniedPath(rr)) throw new Error('unsafe evidence target');
    }
  }
  const diff = git(root, ['-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-textconv', '--binary', 'HEAD', '--']);
  if (diff.includes('GIT binary patch') || diff.length > 45000) throw new Error('diff is binary or too large for review');
  let extra = '';
  for (const name of untracked) {
    const abs = path.join(root, name), st = fs.lstatSync(abs);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 12000) throw new Error('untracked file unsuitable for review');
    const data = fs.readFileSync(abs); if (data.includes(0)) throw new Error('untracked binary file requires manual review');
    extra += `\nUNTRACKED ${JSON.stringify(name)}:\n${data.toString('utf8')}\n`;
    if (diff.length + extra.length > 45000) throw new Error('changes exceed review size limit');
  }
  return { files: all, diff: diff + extra };
}
