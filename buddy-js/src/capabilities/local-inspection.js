// Non-executing source-file observations, not a health or authorization probe.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const packageRoot = fileURLToPath(new URL('../../', import.meta.url));
function sourceStatus(root, relative) {
  if (typeof relative !== 'string' || !/^(src|test|docs)\/[A-Za-z0-9._/-]+$/.test(relative) || relative.split('/').some(part => part === '..' || part === '.')) return 'unsupported';
  try {
    const base=fs.realpathSync(root), file=path.join(base,...relative.split('/'));
    const stat=fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) return 'unsupported';
    const resolved=fs.realpathSync(file), rel=path.relative(base,resolved);
    if (rel === '..' || rel.startsWith('..'+path.sep) || path.isAbsolute(rel)) return 'unsupported';
    return 'present';
  } catch (e) { return e.code === 'ENOENT' ? 'missing' : 'unavailable'; }
}
export function inspectCapabilityFiles(entry, { root = packageRoot } = {}) {
  if (!entry || typeof entry !== 'object') throw new TypeError('capability entry required');
  return Object.freeze({ scope: 'source-files-only', module: sourceStatus(root,entry.module),
    evidence: Object.freeze((Array.isArray(entry.evidence) ? entry.evidence : []).slice(0,20).map(p => Object.freeze({ path:p, status:sourceStatus(root,p) }))),
    note: 'File presence does not establish installation, configuration, authorization, compatibility, health, or usability.' });
}
