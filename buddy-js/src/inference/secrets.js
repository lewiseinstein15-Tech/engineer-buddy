// secrets.js — credential resolution and the small on-disk stores used by the
// inference layer. Nothing here writes a key into buddy.config.json, logs, or
// a git-tracked file.
//
// Resolution order for a provider:
//   1. environment variables named by the provider definition (recommended)
//   2. .buddy/inference/secrets.json, mode 0600, gitignored with .buddy/
// A key is never printed. UI code only sees {present, source, missing}.

import fs from 'node:fs';
import path from 'node:path';

export function inferenceDir(root) {
  return path.join(root, '.buddy', 'inference');
}

export const paths = {
  dir: inferenceDir,
  secrets: (root) => path.join(inferenceDir(root), 'secrets.json'),
  settings: (root) => path.join(inferenceDir(root), 'settings.json'),
  usage: (root) => path.join(inferenceDir(root), 'usage.json'),
  catalogue: (root) => path.join(inferenceDir(root), 'catalogue.json'),
  discoveries: (root) => path.join(inferenceDir(root), 'discoveries.json'),
  routing: (root) => path.join(inferenceDir(root), 'routing.json'),
};

export function readJson(file, fallback = null) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(file, value, { mode = 0o600 } = {}) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode });
    fs.renameSync(tmp, file);
    try {
      fs.chmodSync(file, mode);
    } catch {
      /* best-effort on filesystems without chmod */
    }
    return true;
  } catch {
    return false;
  }
}

export function loadSecrets(root) {
  return readJson(paths.secrets(root), {}) || {};
}

export function saveSecrets(root, secrets) {
  return writeJsonAtomic(paths.secrets(root), secrets, { mode: 0o600 });
}

export function loadSettings(root) {
  return readJson(paths.settings(root), {}) || {};
}

export function saveSettings(root, settings) {
  return writeJsonAtomic(paths.settings(root), settings, { mode: 0o600 });
}

export function loadCatalogue(root) {
  return readJson(paths.catalogue(root), { providers: {} }) || { providers: {} };
}

export function saveCatalogue(root, catalogue) {
  return writeJsonAtomic(paths.catalogue(root), catalogue, { mode: 0o600 });
}

/** Read a secret from env (first non-empty) or the per-provider file entry. */
export function resolveSecret({ envKeys = [], fileValue = null } = {}) {
  for (const key of envKeys) {
    const v = process.env[key];
    if (typeof v === 'string' && v.trim()) return { value: v.trim(), source: `env:${key}` };
  }
  if (typeof fileValue === 'string' && fileValue.trim()) return { value: fileValue.trim(), source: 'file' };
  return null;
}

/**
 * Resolve a provider's credentials without ever exposing the values in the
 * returned status. `values` is for the adapter only.
 */
export function resolveProviderAuth(def, { root = process.cwd(), secrets = null } = {}) {
  const store = secrets || loadSecrets(root);
  const entry = store?.providers?.[def.id] ?? store?.[def.id] ?? null;
  const fileApiKey = typeof entry === 'string' ? entry : entry?.apiKey ?? null;
  const apiKey = resolveSecret({ envKeys: def.envKeys || [], fileValue: fileApiKey });
  const accounts = {};
  const missing = [];
  for (const key of def.accountEnvKeys || []) {
    const fileValue = typeof entry === 'object' ? entry?.[key] ?? null : null;
    const got = resolveSecret({ envKeys: [key], fileValue });
    if (got) accounts[key] = got;
    else missing.push(key);
  }
  const needsKey = def.auth === 'required';
  const present = Boolean(apiKey) && missing.length === 0;
  return {
    required: needsKey,
    present,
    source: apiKey?.source || (present ? 'file' : null),
    values: { apiKey: apiKey?.value || null, ...Object.fromEntries(Object.entries(accounts).map(([k, v]) => [k, v.value])) },
    missing,
    // Never include the secret itself in status output.
    status: present ? 'present' : needsKey ? 'missing' : 'not-required',
  };
}

/** Store a key for a provider in .buddy/inference/secrets.json (mode 0600). */
export function setProviderSecret(root, id, { apiKey, accountId } = {}) {
  if (!id || typeof id !== 'string') throw new Error('provider id required');
  const secrets = loadSecrets(root);
  secrets.providers = secrets.providers && typeof secrets.providers === 'object' ? secrets.providers : {};
  const prev = secrets.providers[id];
  const next = typeof prev === 'object' && prev ? { ...prev } : {};
  if (typeof apiKey === 'string' && apiKey.trim()) next.apiKey = apiKey.trim();
  if (typeof accountId === 'string' && accountId.trim()) next.CLOUDFLARE_ACCOUNT_ID = accountId.trim();
  if (!Object.keys(next).length) throw new Error('no secret value supplied');
  secrets.providers[id] = next;
  if (!saveSecrets(root, secrets)) throw new Error(`could not write ${paths.secrets(root)}`);
  return { provider: id, stored: Object.keys(next) };
}

/** Clear a stored provider key (environment variables are untouched). */
export function clearProviderSecret(root, id) {
  const secrets = loadSecrets(root);
  if (secrets?.providers?.[id]) {
    delete secrets.providers[id];
    return saveSecrets(root, secrets);
  }
  return false;
}

/** UI-safe auth summary. */
export function authSummary(def, opts) {
  const a = resolveProviderAuth(def, opts);
  return {
    required: a.required,
    present: a.present,
    source: a.source,
    missing: a.missing,
    status: a.status,
  };
}
