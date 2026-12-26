// Explicit local metadata snapshot storage. Parent directory must be trusted;
// this is not a concurrency or authorization boundary and is not an audit log.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { serializeRegistry, parseRegistrySnapshot, MAX_REGISTRY_SNAPSHOT_BYTES } from './registry-snapshot.js';
const C = fs.constants;
function requireNoFollow() { if (typeof C.O_NOFOLLOW !== 'number') throw new Error('safe registry storage is unsupported on this platform'); }
function existingTarget(file) {
  try { const stat=fs.lstatSync(file); if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('registry snapshot must be a regular file'); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
}
export function saveRegistrySnapshot(file, registry) {
  requireNoFollow();
  if (typeof file !== 'string' || !file) throw new TypeError('snapshot path required');
  const data=serializeRegistry(registry); // Validate before touching the target.
  existingTarget(file);
  const temp=path.join(path.dirname(file), `.buddy-registry-${randomUUID()}.tmp`);
  let fd;
  try {
    fd=fs.openSync(temp, C.O_WRONLY | C.O_CREAT | C.O_EXCL | C.O_NOFOLLOW, 0o600);
    fs.writeFileSync(fd, data, 'utf8'); fs.fsyncSync(fd); fs.closeSync(fd); fd=undefined;
    // Recheck to avoid replacing a deliberately supplied symlink; callers must
    // still prevent concurrent modification of the parent directory.
    existingTarget(file); fs.renameSync(temp,file);
  } finally { if(fd!==undefined) fs.closeSync(fd); try { fs.unlinkSync(temp); } catch {} }
}
export function loadRegistrySnapshot(file) {
  requireNoFollow();
  if (typeof file !== 'string' || !file) throw new TypeError('snapshot path required');
  const fd=fs.openSync(file,C.O_RDONLY | C.O_NOFOLLOW | (C.O_NONBLOCK || 0));
  try {
    const stat=fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error('registry snapshot must be a regular file');
    if (stat.size > MAX_REGISTRY_SNAPSHOT_BYTES) throw new RangeError('capability snapshot too large');
    const chunks=[];let total=0;const buffer=Buffer.allocUnsafe(16384);let n;
    while ((n=fs.readSync(fd,buffer,0,buffer.length,null)) > 0) {
      total+=n;if(total>MAX_REGISTRY_SNAPSHOT_BYTES)throw new RangeError('capability snapshot too large');
      chunks.push(Buffer.from(buffer.subarray(0,n)));
    }
    return parseRegistrySnapshot(Buffer.concat(chunks,total).toString('utf8'));
  } finally { fs.closeSync(fd); }
}
