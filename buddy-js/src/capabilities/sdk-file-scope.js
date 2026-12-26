// Optional confirmation-time exact-path filter. This is not an OS sandbox.
import fs from 'node:fs';
import path from 'node:path';
import { isSecretPath } from '../tools/local.js';
import { isAgentDeniedPath } from '../harness/scaffold.js';
const COMMANDS = new Set(['view', 'create', 'str_replace', 'insert', 'undo_edit']);
function relativeName(value) {
  if (typeof value !== 'string' || !value || value.length > 1000 || path.isAbsolute(value) || /[\\\x00-\x1f\x7f-\x9f]/.test(value)) return null;
  const parts = value.split('/');
  if (parts.some(p => !p || p === '.' || p === '..' || p === '.git' || p === '.buddy') || isSecretPath(value) || isAgentDeniedPath(value)) return null;
  return value;
}
function noSymlinks(root, relative) {
  let current = root;
  const parts = relative.split('/');
  for (let i=0; i<parts.length; i++) {
    current = path.join(current, parts[i]);
    try {
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink() || (i < parts.length - 1 && !stat.isDirectory()) || (i === parts.length - 1 && (!stat.isFile() || stat.nlink !== 1))) return false;
    } catch (e) { if (e.code === 'ENOENT' && i === parts.length - 1) return true; return false; }
  }
  return true;
}
export function createSdkFileScope({ root, workerMode, paths, grants }) {
  if (!['sdk-local','sdk-isolated'].includes(workerMode)) throw new TypeError('file scope requires an SDK worker');
  if (!Array.isArray(grants) || !grants.includes('file-editor') || grants.includes('terminal')) throw new TypeError('file scope requires file-editor grant and forbids terminal grant');
  if (!Array.isArray(paths) || !paths.length || paths.length > 32) throw new TypeError('file scope requires 1 to 32 paths');
  const names = paths.map(relativeName);
  if (names.some(n => !n) || new Set(names).size !== names.length) throw new TypeError('invalid or duplicate scoped file path');
  const workspace = fs.realpathSync(root);
  if (!fs.statSync(workspace).isDirectory()) throw new TypeError('workspace must be a directory');
  const allowed = new Set(names);
  function normalize(value) {
    // A native absolute path on Windows carries backslashes; convert it to a
    // relative POSIX name before the separator check. relativeName() still
    // refuses backslashes in anything that arrives relative.
    if (typeof value !== 'string' || /[\x00-\x1f\x7f-\x9f]/.test(value) || value.split('/').some(part => part === '.' || part === '..')) return null;
    if (path.isAbsolute(value)) {
      const base = workerMode === 'sdk-isolated' ? '/workspace' : workspace;
      const relative = path.relative(base,value);
      if (!relative || relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) return null;
      value = relative.split(path.sep).join('/');
    }
    return relativeName(value);
  }
  return Object.freeze({
    evaluate(actions, phase) {
      if (!Array.isArray(actions) || !actions.length || actions.length > 10 || !['action','promotion'].includes(phase)) return false;
      return actions.every(item => {
        if (!item || !item.action || typeof item.action !== 'object' || Array.isArray(item.action)) return false;
        if (phase === 'promotion' ? item.tool !== 'promote_staged_file' : item.tool !== 'file_editor' || !COMMANDS.has(item.action.command)) return false;
        const name = normalize(item.action.path);
        return Boolean(name && allowed.has(name) && noSymlinks(workspace, name));
      });
    },
  });
}
