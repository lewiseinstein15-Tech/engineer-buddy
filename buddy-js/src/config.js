// config.js — load buddy.config.json (cwd first, then module dir), deep-merge
// over built-in defaults, apply BUDDY_* env overrides. Never throws.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const DEFAULT_CONFIG = {
  // Keyless providers lead. Key-required free-tier providers are appended
  // automatically when their credential resolves (see src/inference/registry).
  gatewayOrder: ['blockrun', 'kilo', 'llm7', 'pollinations', 'duckai'],
  gateways: {
    // The keyless relays use the literal bearer values inside their adapters;
    // never write those placeholders into the tracked config.
    kilo: { enabled: true, baseUrl: 'https://api.kilo.ai/api/openrouter', models: 'auto', preferredModels: ['upstage/solar-mini-4-5-free', 'kilo-auto/free'] },
    llm7: { enabled: true, baseUrl: 'https://api.llm7.io/v1', models: ['codestral-latest', 'gpt-oss:20b'] },
    pollinations: { enabled: true, baseUrl: 'https://text.pollinations.ai', models: ['openai-fast'] },
    duckai: { enabled: true, baseUrl: 'https://duckduckgo.com/duckchat', models: ['gpt-4o-mini'] },
    ollama: { enabled: false, baseUrl: 'http://127.0.0.1:11434', models: ['qwen2.5-coder:3b'] },
  },
  // New unified provider overrides. Empty means "use the catalogue defaults".
  // Never put an API key here; use env vars or `buddy providers key`.
  providers: {},
  routing: {
    mode: 'auto', // 'auto' | 'off'
    allowPaid: false, // paid models are opt-in
    allowRestricted: false, // identity-verified/restricted providers are opt-in
    priorities: {},
    taskChains: {},
  },
  review: {
    maxDiffChars: 80000,
    maxFileChars: 30000,
    maxFindings: 8,
    requestChangesOnCritical: true,
    approveWhenClean: false,
    skipBots: true,
    skipDrafts: true,
    deepModeChangedLineThreshold: 200,
    deepMaxFiles: 3,
    excludeFiles: ['**/.env*', '**/*.pem', '**/*.key', '**/*.p12', '**/secrets.*'],
    labels: { clean: 'buddy:clean', changes: 'buddy:changes-requested', critical: 'buddy:critical' },
  },
  circuitBreaker: { failureThreshold: 2, cooldownMs: 120000, maxRoundTrips: 2 },
  // firstPayloadMs (v0.69.2): bound the wait for the first real SSE payload —
  // a relay holding the stream open with only keepalive comments must not
  // hang a turn; the gateway aborts and the router fails over.
  timeouts: { chatMs: 150000, httpMs: 30000, firstPayloadMs: 60000 },
  // v0.2 — write path (issue fixer). Conservative by default.
  write: {
    maxFilesChanged: 10,
    maxLinesChanged: 600,
    requireTestsPass: true,
    maxRepairLoops: 2,
    branchPrefix: 'buddy/',
    commitIdentity: { name: 'engineer-buddy[bot]', email: 'engineer-buddy[bot]@users.noreply.github.com' },
  },
  // v0.2 — dependency auditor
  audit: { maxAdvisories: 15 },
  // v0.2 — command handle (comments starting with this trigger the buddy)
  handle: '@engineer-buddy',
};

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function deepMerge(base, over) {
  if (!isPlainObject(over)) return base;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) {
    out[k] = isPlainObject(v) && isPlainObject(base?.[k]) ? deepMerge(base[k], v) : v;
  }
  return out;
}

function findConfigFile(explicit) {
  const candidates = [];
  if (explicit) candidates.push(explicit);
  candidates.push(path.join(process.cwd(), 'buddy.config.json'));
  candidates.push(path.join(__dirname, '..', 'buddy.config.json'));
  for (const c of candidates) {
    try {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    } catch {
      /* ignore */
    }
  }
  return null;
}

export function loadConfig({ file } = {}) {
  let user = {};
  const found = findConfigFile(file);
  if (found) {
    try {
      user = JSON.parse(fs.readFileSync(found, 'utf8'));
      console.error(`[buddy] config: ${found}`);
    } catch (e) {
      console.error(`[buddy] WARN: failed to parse ${found}: ${e.message}`);
    }
  }
  const cfg = deepMerge(DEFAULT_CONFIG, user);

  // Env overrides (handy in CI).
  if (process.env.BUDDY_GATEWAY_ORDER) {
    cfg.gatewayOrder = process.env.BUDDY_GATEWAY_ORDER.split(',').map((s) => s.trim()).filter(Boolean);
  }
  if (process.env.BUDDY_DISABLE_GATEWAYS) {
    for (const g of process.env.BUDDY_DISABLE_GATEWAYS.split(',').map((s) => s.trim()).filter(Boolean)) {
      if (cfg.gateways[g]) cfg.gateways[g].enabled = false;
      cfg.providers[g] = { ...(cfg.providers[g] || {}), enabled: false };
    }
  }
  if (process.env.BUDDY_DISABLE_PROVIDERS) {
    for (const p of process.env.BUDDY_DISABLE_PROVIDERS.split(',').map((s) => s.trim()).filter(Boolean)) {
      cfg.providers[p] = { ...(cfg.providers[p] || {}), enabled: false };
    }
  }
  if (process.env.BUDDY_ENABLE_PROVIDERS) {
    for (const p of process.env.BUDDY_ENABLE_PROVIDERS.split(',').map((s) => s.trim()).filter(Boolean)) {
      cfg.providers[p] = { ...(cfg.providers[p] || {}), enabled: true };
    }
  }
  if (process.env.BUDDY_ALLOW_PAID === '1' || process.env.BUDDY_ALLOW_PAID === 'true') cfg.routing.allowPaid = true;
  if (process.env.BUDDY_ALLOW_RESTRICTED === '1' || process.env.BUDDY_ALLOW_RESTRICTED === 'true') cfg.routing.allowRestricted = true;
  if (process.env.BUDDY_ROUTING === 'off') cfg.routing.mode = 'off';
  return cfg;
}
