// discovery/index.js — read public catalogues, diff them against the built-in
// catalogue, and optionally apply the result as UNVERIFIED entries.
//
// Safety contract:
//   - discovery only GETs documentation/data; it never clones or executes it
//   - every candidate starts UNVERIFIED and cannot be routed to
//   - `apply` never enables a provider and never overwrites a built-in
//   - `verify` performs a live /models + tiny-chat probe; only then may the
//     user explicitly enable the provider
//   - no credentials are sent to discovery sources

import { PROVIDER_BY_ID, PROVIDERS } from '../catalog.js';
import { loadCatalogue, saveCatalogue, paths, writeJsonAtomic } from '../secrets.js';
import {
  parseAwesomeFreeAi,
  parseFreeLlmApiHub,
  parseFreeLlmApiDeals,
  parseFreeAiToday,
  parseGatewayModelsYaml,
  parseMarkdownCatalog,
  mergeCandidates,
  safeHttps,
} from './parsers.js';
import { DISCOVERY_SOURCES, discoveryFetch, discoveryJson } from './sources.js';

function parseContext(v) {
  const s = String(v || '').trim().toUpperCase();
  const m = /^([\d.]+)\s*([KMB])?$/.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  const mult = m[2] === 'B' ? 1e9 : m[2] === 'M' ? 1e6 : m[2] === 'K' ? 1e3 : 1;
  return Math.round(n * mult);
}

function fromGatewayYaml(models) {
  return {
    id: 'free-llm-gateway',
    name: 'MrFadiAi free-llm-gateway (self-hosted)',
    category: 'gateway',
    baseUrl: '',
    docsUrl: 'https://github.com/MrFadiAi/free-llm-gateway',
    evidenceUrl: 'https://raw.githubusercontent.com/MrFadiAi/free-llm-gateway/master/models.yaml',
    openaiCompatible: true,
    auth: 'required',
    free: true,
    freeTier: 'Self-hosted gateway; requires the upstream provider keys. It does not independently supply free inference.',
    quotaText: '',
    models: models.map((m) => ({
      id: m.id,
      name: m.name || m.id,
      context: parseContext(m.context),
      maxOutput: null,
      free: null,
      capabilities: {
        text: true,
        streaming: m.capabilities?.supports_streaming !== false,
        tools: m.capabilities?.supports_tools === true,
        structured: false,
        vision: m.capabilities?.supports_vision === true,
        embeddings: false,
        reasoning: false,
        coding: /coder|code|qwen|deepseek|glm|devstral/i.test(m.id),
      },
      source: 'free-llm-gateway',
      verified: false,
    })),
    source: 'free-llm-gateway',
    sources: ['https://github.com/MrFadiAi/free-llm-gateway'],
    confidence: 'unverified',
    status: 'UNVERIFIED',
    verified: false,
    needsEndpoint: true,
  };
}

async function collectSource(source, { fetchImpl, timeoutMs }) {
  const out = { id: source.id, name: source.name, ok: false, candidates: [], offers: [], error: null, fetched: [] };
  const opts = { fetchImpl, timeoutMs };
  try {
    if (source.kind === 'freeai') {
      const [m, p] = await Promise.all([discoveryJson(source.modelsUrl, opts), discoveryJson(source.providersUrl, opts)]);
      out.fetched.push({ url: source.modelsUrl, ok: m.ok, status: m.status, error: m.error || null });
      out.fetched.push({ url: source.providersUrl, ok: p.ok, status: p.status, error: p.error || null });
      if (!m.ok && !p.ok) throw new Error(m.error || p.error || 'both endpoints failed');
      out.candidates.push(...parseFreeAiToday(m.json || {}, p.json || {}));
      out.ok = m.ok || p.ok;
    } else if (source.kind === 'awesome-free-ai') {
      const [p, m] = await Promise.all([discoveryJson(source.providersUrl, opts), discoveryJson(source.modelsUrl, opts)]);
      out.fetched.push({ url: source.providersUrl, ok: p.ok, status: p.status, error: p.error || null });
      out.fetched.push({ url: source.modelsUrl, ok: m.ok, status: m.status, error: m.error || null });
      if (!p.ok) throw new Error(p.error || 'providers.json failed');
      out.candidates.push(...parseAwesomeFreeAi(p.json, m.json || []));
      out.ok = true;
    } else if (source.kind === 'hub') {
      const r = await discoveryJson(source.providersUrl, opts);
      out.fetched.push({ url: source.providersUrl, ok: r.ok, status: r.status, error: r.error || null });
      if (!r.ok) throw new Error(r.error || 'providers.json failed');
      out.candidates.push(...parseFreeLlmApiHub(r.json));
      out.ok = true;
    } else if (source.kind === 'deals') {
      const r = await discoveryJson(source.dealsUrl, opts);
      out.fetched.push({ url: source.dealsUrl, ok: r.ok, status: r.status, error: r.error || null });
      if (!r.ok) throw new Error(r.error || 'deals.json failed');
      out.offers.push(...parseFreeLlmApiDeals(r.json));
      out.ok = true;
    } else if (source.kind === 'gateway-yaml') {
      const r = await discoveryFetch(source.modelsUrl, opts);
      out.fetched.push({ url: source.modelsUrl, ok: r.ok, status: r.status, error: r.error || null });
      if (!r.ok) throw new Error(r.error || 'models.yaml failed');
      const models = parseGatewayModelsYaml(r.text);
      out.candidates.push(fromGatewayYaml(models));
      out.ok = true;
    } else if (source.kind === 'markdown') {
      let lastError = null;
      for (const url of source.readmeUrls || []) {
        const r = await discoveryFetch(url, opts);
        out.fetched.push({ url, ok: r.ok, status: r.status, error: r.error || null });
        if (r.ok && r.text) {
          out.candidates.push(...parseMarkdownCatalog(r.text, { source: source.id, sourceUrl: url }));
          out.ok = true;
          break;
        }
        lastError = r.error || `HTTP ${r.status}`;
      }
      if (!out.ok) throw new Error(lastError || 'README failed');
    } else {
      throw new Error(`unknown source kind ${source.kind}`);
    }
  } catch (e) {
    out.error = e.message || String(e);
  }
  return out;
}

function modelKey(m) {
  return String(m?.id || '').trim();
}

function compareToKnown(candidates, { root, now }) {
  const catalogue = loadCatalogue(root);
  const known = new Map();
  for (const p of PROVIDERS) known.set(p.id, p);
  for (const [id, p] of Object.entries(catalogue.providers || {})) if (!known.has(id)) known.set(id, p);
  const newProviders = [];
  const changed = [];
  const newModels = [];
  const removedModels = [];
  let observations = 0;
  for (const c of candidates) {
    const prev = known.get(c.id);
    const actionable = Boolean(c.baseUrl);
    if (!prev) {
      if (actionable) {
        newProviders.push({ id: c.id, name: c.name, baseUrl: c.baseUrl, free: c.free, models: c.models.length, source: c.source });
        for (const m of c.models) newModels.push({ provider: c.id, model: m.id, free: m.free, source: c.source });
      } else {
        observations++;
      }
      continue;
    }
    const diffs = [];
    if (c.baseUrl && prev.baseUrl && c.baseUrl.replace(/\/+$/, '') !== prev.baseUrl.replace(/\/+$/, '')) diffs.push(`baseUrl ${prev.baseUrl} → ${c.baseUrl}`);
    if (prev.free != null && c.free != null && prev.free !== c.free) diffs.push(`free ${prev.free} → ${c.free}`);
    if (c.freeTier && prev.freeTier && c.freeTier.trim() !== prev.freeTier.trim()) diffs.push('free-tier text changed');
    const prevModels = new Set((prev.models || []).map(modelKey));
    const nextModels = new Set(c.models.map(modelKey));
    const added = c.models.filter((m) => !prevModels.has(m.id));
    if (added.length) {
      diffs.push(`+${added.length} models`);
      for (const m of added) newModels.push({ provider: c.id, model: m.id, free: m.free, source: c.source });
    }
    // An empty model list is not evidence that everything disappeared; only
    // compare removals when the source actually supplied a catalogue.
    if (c.models.length) {
      const removed = [...prevModels].filter((id) => id && !nextModels.has(id));
      if (removed.length) {
        diffs.push(`-${removed.length} models`);
        for (const model of removed) removedModels.push({ provider: c.id, model, source: c.source });
      }
    }
    if (diffs.length) changed.push({ id: c.id, name: c.name, diffs, source: c.source });
  }
  const discoveredIds = new Set(Object.keys(catalogue.providers || {}));
  const present = new Set(candidates.map((c) => c.id));
  const disappeared = [...discoveredIds].filter((id) => !PROVIDER_BY_ID.has(id) && !present.has(id));
  const conflicts = candidates.flatMap((c) => (c.conflicts || []).map((x) => ({ id: c.id, ...x })));
  return { newProviders, changed, newModels, removedModels, disappeared, conflicts, observations, generatedAt: now };
}

/**
 * Run all discovery sources. Writes .buddy/inference/discoveries.json and
 * returns the report. No provider is enabled or modified.
 */
export async function runDiscovery({ root = process.cwd(), fetchImpl = globalThis.fetch, sources = DISCOVERY_SOURCES, timeoutMs = 20000, now = new Date().toISOString() } = {}) {
  const sourceReports = [];
  const allCandidates = [];
  const allOffers = [];
  for (const source of sources) {
    const report = await collectSource(source, { fetchImpl, timeoutMs });
    sourceReports.push({
      id: report.id,
      name: report.name,
      ok: report.ok,
      error: report.error,
      candidates: report.candidates.length,
      offers: report.offers.length,
      fetched: report.fetched,
    });
    allCandidates.push(...report.candidates);
    allOffers.push(...report.offers);
  }
  const merged = mergeCandidates(allCandidates);
  const changes = compareToKnown(merged, { root, now });
  const report = {
    generatedAt: now,
    sources: sourceReports,
    summary: {
      sources: sourceReports.length,
      sourcesOk: sourceReports.filter((s) => s.ok).length,
      providers: merged.length,
      offers: allOffers.length,
      newProviders: changes.newProviders.length,
      observations: changes.observations,
      changedProviders: changes.changed.length,
      newModels: changes.newModels.length,
      removedModels: changes.removedModels.length,
      conflicts: changes.conflicts.length,
      disappeared: changes.disappeared.length,
    },
    changes,
    candidates: merged,
    offers: allOffers,
  };
  writeJsonAtomic(paths.discoveries(root), report, { mode: 0o600 });
  return report;
}

/**
 * Apply the discovered candidates as UNVERIFIED catalogue entries. Built-in
 * providers are recorded as observations only; their status is never
 * downgraded by a third-party source.
 */
export function applyDiscoveries(root, report) {
  if (!report?.candidates?.length) return { added: 0, observed: 0, skipped: 0 };
  const catalogue = loadCatalogue(root);
  catalogue.providers = catalogue.providers && typeof catalogue.providers === 'object' ? catalogue.providers : {};
  catalogue.observations = catalogue.observations && typeof catalogue.observations === 'object' ? catalogue.observations : {};
  let added = 0;
  let observed = 0;
  let skipped = 0;
  for (const c of report.candidates) {
    if (!c?.id || (!safeHttps(c.docsUrl || '') && !safeHttps(c.baseUrl || ''))) {
      skipped++;
      continue;
    }
    if (!PROVIDER_BY_ID.has(c.id) && !c.baseUrl) {
      // A documentation link without an endpoint is a lead, not an adapter.
      // Keep it in discoveries.json; do not create a catalogue entry that can
      // never be verified.
      skipped++;
      continue;
    }
    const models = (c.models || []).map((m) => ({ ...m, source: c.source, verified: false }));
    if (PROVIDER_BY_ID.has(c.id)) {
      catalogue.observations[c.id] = {
        ...(catalogue.observations[c.id] || {}),
        name: c.name,
        baseUrl: c.baseUrl || '',
        docsUrl: c.docsUrl || '',
        free: c.free,
        freeTier: c.freeTier,
        quotaText: c.quotaText,
        models,
        source: c.source,
        sources: c.sources || [],
        fetchedAt: report.generatedAt,
        confidence: c.confidence,
      };
      observed++;
      continue;
    }
    const adapter = c.openaiCompatible === true && c.baseUrl ? 'openai' : 'none';
    const existing = catalogue.providers[c.id] || {};
    catalogue.providers[c.id] = {
      ...existing,
      id: c.id,
      name: c.name || c.id,
      adapter: existing.adapter || adapter,
      baseUrl: c.baseUrl || existing.baseUrl || '',
      docsUrl: c.docsUrl || existing.docsUrl || '',
      signupUrl: c.signupUrl || existing.signupUrl || '',
      auth: existing.auth || 'required',
      envKeys: existing.envKeys || [],
      accountEnvKeys: existing.accountEnvKeys || [],
      free: c.free,
      freeTier: c.freeTier || '',
      quota: existing.quota || {},
      quotaText: c.quotaText || '',
      capabilities: existing.capabilities || {
        text: true,
        streaming: true,
        tools: false,
        structured: false,
        vision: false,
        embeddings: false,
        reasoning: false,
        coding: false,
      },
      models: models.length
        ? [...(existing.models || []), ...models.filter((m) => !(existing.models || []).some((e) => e.id === m.id))]
        : existing.models || [],
      modelDiscovery: Boolean(c.baseUrl),
      status: existing.verified ? existing.status : 'UNVERIFIED',
      verified: Boolean(existing.verified),
      enabledByDefault: false,
      priority: existing.priority ?? 500,
      restrictions: c.restrictions || existing.restrictions || '',
      privacy: existing.privacy || { retention: 'unknown', training: 'unknown', jurisdiction: 'unknown', notes: '' },
      notes: `Discovered from ${c.source}. Unverified: add a base URL/key if needed, then run \`buddy providers verify ${c.id}\`.`,
      lastVerified: '',
      source: c.source,
      sources: c.sources || [],
      fetchedAt: report.generatedAt,
    };
    added++;
  }
  catalogue.updatedAt = report.generatedAt;
  saveCatalogue(root, catalogue);
  return { added, observed, skipped };
}

/** Mark a discovered provider verified after a live probe. */
export function markVerified(root, id, { ok, status, error = '', models = null, baseUrl = '', docsUrl = '', latencyMs = null } = {}) {
  const catalogue = loadCatalogue(root);
  const p = catalogue.providers?.[id];
  if (!p) return false;
  p.verified = Boolean(ok);
  p.status = status || (ok ? 'AVAILABLE' : 'TEMPORARILY UNAVAILABLE');
  p.lastVerified = new Date().toISOString();
  p.lastError = ok ? '' : String(error || '').slice(0, 300);
  p.verification = {
    method: 'live /models + tiny chat probe',
    endpoint: baseUrl || p.baseUrl || '',
    docsUrl: docsUrl || p.docsUrl || '',
    checkedAt: p.lastVerified,
    ok: Boolean(ok),
    latencyMs: Number.isFinite(latencyMs) ? latencyMs : null,
  };
  if (ok && Array.isArray(models) && models.length) p.models = models;
  saveCatalogue(root, catalogue);
  return true;
}

/** Probe a discovered provider and persist the result. */
export async function verifyDiscoveredProvider(registry, id, { timeoutMs = 15000 } = {}) {
  const def = registry.definition(id);
  if (!def) return { id, ok: false, status: 'UNVERIFIED', error: 'unknown provider' };
  if (!def.baseUrl && def.adapter === 'openai') {
    return { id, ok: false, status: 'UNVERIFIED', error: `no baseUrl; add providers.${id}.baseUrl to buddy.config.json` };
  }
  const probe = await registry.probe(id, { timeoutMs, force: true });
  const models = registry.modelCache.get(id) || null;
  markVerified(registry.root, id, {
    ok: probe.ok,
    status: probe.status,
    error: probe.error,
    models,
    baseUrl: def.baseUrl,
    docsUrl: def.docsUrl,
    latencyMs: probe.latencyMs,
  });
  // Reload so the registry sees the updated status/verified flag.
  registry.catalogue = loadCatalogue(registry.root);
  registry.gatewayCache.delete(id);
  return probe;
}
