// Explicit interchange for the metadata registry. No file is read or written.
// Version 1 is the first persisted/interchange format; unknown versions fail
// closed rather than inventing a migration or treating metadata as authority.
import { CAPABILITY_SCHEMA_VERSION, CapabilityRegistry } from './registry.js';
export const MAX_REGISTRY_SNAPSHOT_BYTES = 1024 * 1024;
export function serializeRegistry(registry) {
  if (!(registry instanceof CapabilityRegistry)) throw new TypeError('capability registry required');
  const entries = registry.list().map(({ schemaVersion, metadata, states, readiness, authorization, ...entry }) => entry);
  const text = JSON.stringify({ schemaVersion: CAPABILITY_SCHEMA_VERSION, entries });
  if (Buffer.byteLength(text, 'utf8') > MAX_REGISTRY_SNAPSHOT_BYTES) throw new RangeError('capability snapshot too large');
  return text;
}
export function parseRegistrySnapshot(text) {
  if (typeof text !== 'string') throw new TypeError('capability snapshot must be text');
  if (Buffer.byteLength(text, 'utf8') > MAX_REGISTRY_SNAPSHOT_BYTES) throw new RangeError('capability snapshot too large');
  let value; try { value = JSON.parse(text); } catch { throw new TypeError('invalid capability snapshot JSON'); }
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== 'entries,schemaVersion') throw new TypeError('invalid capability snapshot envelope');
  if (value.schemaVersion !== CAPABILITY_SCHEMA_VERSION) throw new TypeError('unsupported capability snapshot version');
  return new CapabilityRegistry(value.entries);
}
