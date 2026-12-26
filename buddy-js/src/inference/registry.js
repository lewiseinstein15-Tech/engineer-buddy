// registry.js — turns provider definitions + config + credentials into live
// gateway adapters, and exposes the management/status view.
//
// Legacy gateways (kilo, llm7, pollinations, duckai, ollama) are built by the
// existing brain registry and passed in. New providers are built here from
// the catalogue. A provider with no credential is NOT turned into a fake
// adapter: it stays in the table with REQUIRES API KEY and is never routed to.

import { PROVIDERS, PROVIDER_BY_ID, STATUS, publicProvider } from './catalog.js';
import { loadCatalogue, loadSettings, saveSettings, resolveProviderAuth, paths } from './secrets.js';
import { UsageTracker } from './usage.js';
import { createOpenAICompatibleGateway } from './openai.js';
import { createGeminiGateway } from './gemini.js';
import { createCloudflareGateway } from './cloudflare.js';
import { createCohereGateway } from './cohere.js';

function cfgFor(config, id) {
  return config?.providers?.[id] && typeof config.providers[id] === 'object' ? config.providers[id] : {};
}

function settingsFor(root, id) {
  const s = loadSettings(root);
  return s?.providers?.[id] && typeof s.providers[id] === 'object' ? s.providers[id] : {};
}

function isPaid(def) {
  return def.free === false;
}

function isRestricted(def) {
  return def.status === STATUS.RESTRICTED || Boolean(def.restrictions) || Boolean(def.researchOnly);
}

function isDiscontinued(def) {
  return def.status === STATUS.DISCONTINUED;
}

function isUnverified(def) {
  return def.status === STATUS.UNVERIFIED;
}

export class ProviderRegistry {
  constructor({
    root = process.cwd(),
    config = {},
    legacyGateways = new Map(),
    providers = PROVIDERS,
    usage = null,
    now = () => Date.now(),
  } = {}) {
    this.root = root;
    this.config = config;
    this.legacyGateways = legacyGateways;
    this.baseProviders = providers;
    this.usage = usage || new UsageTracker({ root, now });
    this.now = now;
    this.catalogue = loadCatalogue(root);
    this.gatewayCache = new Map();
    this.modelCache = new Map();
    this.lastErrors = new Map();
  }

  /** Built-in providers plus verified/discovered catalogue entries. */
  definitions() {
    const extra = this.catalogue?.providers && typeof this.catalogue.providers === 'object' ? this.catalogue.providers : {};
    const applyConfig = (p) => {
      const cfg = cfgFor(this.config, p.id);
      const out = { ...p };
      for (const key of ['name', 'adapter', 'baseUrl', 'nativeBaseUrl', 'docsUrl', 'signupUrl', 'privacyUrl', 'auth', 'free', 'freeTier', 'quota', 'restrictions', 'status', 'enabledByDefault', 'priority', 'headers', 'ctxLimit', 'embeddingModel', 'accountId']) {
        if (cfg[key] !== undefined) out[key] = cfg[key];
      }
      if (cfg.apiKeyEnv) out.envKeys = Array.isArray(cfg.apiKeyEnv) ? cfg.apiKeyEnv : [cfg.apiKeyEnv];
      else if (Array.isArray(cfg.envKeys)) out.envKeys = cfg.envKeys;
      if (cfg.accountIdEnv) out.accountEnvKeys = Array.isArray(cfg.accountIdEnv) ? cfg.accountIdEnv : [cfg.accountIdEnv];
      else if (Array.isArray(cfg.accountEnvKeys)) out.accountEnvKeys = cfg.accountEnvKeys;
      if (Array.isArray(cfg.models)) {
        const baseCaps = out.capabilities || {};
        out.models = cfg.models.map((m) => (typeof m === 'string'
          ? { id: m, name: m, context: null, maxOutput: null, free: out.free === true ? true : out.free === false ? false : null, capabilities: { ...baseCaps }, source: 'config', verified: false }
          : m));
      }
      // Third-party observations can enrich a built-in provider's catalogue,
      // but they are never routable until a live probe confirms the model.
      const observed = this.catalogue?.observations?.[p.id]?.models;
      if (Array.isArray(observed) && observed.length) {
        const byId = new Map((out.models || []).map((m) => [m.id, m]));
        for (const m of observed) {
          if (!m?.id || byId.has(m.id)) continue;
          byId.set(m.id, { ...m, provider: p.id, source: 'discovery', verified: false, available: false });
        }
        out.models = [...byId.values()];
      }
      return out;
    };
    const out = this.baseProviders.map((p) => applyConfig({ ...p, ...(extra[p.id] || {}), builtin: true }));
    for (const [id, p] of Object.entries(extra)) {
      if (PROVIDER_BY_ID.has(id)) continue;
      out.push(applyConfig({ ...p, id, builtin: false, status: p.status || STATUS.UNVERIFIED, enabledByDefault: false, priority: p.priority ?? 500 }));
    }
    return out;
  }

  definition(id) {
    return this.definitions().find((p) => p.id === id) || null;
  }

  auth(def) {
    return resolveProviderAuth(def, { root: this.root });
  }

  /** Whether the provider should be considered for the chain. */
  isEnabled(def) {
    if (!def || def.adapter === 'none' || isDiscontinued(def)) return false;
    const cfg = cfgFor(this.config, def.id);
    const settings = settingsFor(this.root, def.id);
    if (settings.enabled === false || cfg.enabled === false) return false;
    if (def.configOnly && cfg.enabled !== true) return false;
    if (cfg.enabled === true) return true;
    if (settings.enabled === true) return true;
    // Paid providers require an explicit opt-in; free-tier providers with a
    // key auto-join so setting GROQ_API_KEY is enough.
    if (isPaid(def)) return false;
    if (isRestricted(def)) return false;
    if (isUnverified(def) && !def.builtin) return false;
    if (def.enabledByDefault) return true;
    if (def.auth === 'required') return Boolean(this.auth(def).present);
    return false;
  }

  /** Build (or return) the gateway adapter for one provider. */
  gateway(id, { force = false } = {}) {
    const def = this.definition(id);
    if (!def) return null;
    if (this.gatewayCache.has(id)) return this.gatewayCache.get(id);
    if (def.adapter === 'none' || isDiscontinued(def)) return null;
    if (!force && !this.isEnabled(def)) return null;
    const cfg = cfgFor(this.config, def.id);
    const auth = this.auth(def);
    if (def.auth === 'required' && !auth.present) {
      this.lastErrors.set(id, `missing ${def.envKeys.join(' or ') || 'credential'}`);
      return null;
    }
    let gw = null;
    try {
      if (def.adapter === 'legacy') {
        gw = this.legacyGateways.get(def.gateway || def.id) || null;
      } else if (def.adapter === 'openai') {
        const baseUrl = cfg.baseUrl || def.baseUrl;
        const headers = {
          ...(cfg.headers || {}),
          ...(def.id === 'openrouter' ? { 'HTTP-Referer': 'https://github.com/engineer-buddy', 'X-Title': 'Engineer Buddy' } : {}),
        };
        gw = createOpenAICompatibleGateway(def, {
          ...cfg,
          baseUrl,
          apiKey: auth.values.apiKey,
          accountId: auth.values.CLOUDFLARE_ACCOUNT_ID || cfg.accountId || null,
          models: Array.isArray(cfg.models) ? cfg.models : (def.models || []).map((m) => m.id),
          headers,
          name: def.id,
        }, this.config.timeouts || {});
      } else if (def.adapter === 'gemini') {
        gw = createGeminiGateway(def, {
          ...cfg,
          baseUrl: cfg.baseUrl || def.baseUrl,
          apiKey: auth.values.apiKey,
          models: Array.isArray(cfg.models) ? cfg.models : (def.models || []).map((m) => m.id),
          name: def.id,
        }, this.config.timeouts || {});
      } else if (def.adapter === 'cloudflare') {
        gw = createCloudflareGateway(def, {
          ...cfg,
          baseUrl: cfg.baseUrl || def.baseUrl,
          nativeBaseUrl: cfg.nativeBaseUrl || def.nativeBaseUrl,
          apiKey: auth.values.apiKey,
          accountId: auth.values.CLOUDFLARE_ACCOUNT_ID || cfg.accountId || null,
          models: Array.isArray(cfg.models) ? cfg.models : (def.models || []).map((m) => m.id),
          name: def.id,
        }, this.config.timeouts || {});
      } else if (def.adapter === 'cohere') {
        gw = createCohereGateway(def, {
          ...cfg,
          baseUrl: cfg.baseUrl || def.baseUrl,
          apiKey: auth.values.apiKey,
          models: Array.isArray(cfg.models) ? cfg.models : (def.models || []).map((m) => m.id),
          name: def.id,
        }, this.config.timeouts || {});
      }
    } catch (e) {
      this.lastErrors.set(id, e.message || String(e));
      gw = null;
    }
    if (gw) this.gatewayCache.set(id, gw);
    return gw;
  }

  /** Map of provider id -> adapter, in chain order. */
  gateways() {
    const out = new Map();
    for (const def of this.definitions()) {
      const gw = this.gateway(def.id);
      if (gw) out.set(def.id, gw);
    }
    return out;
  }

  /** Chain order: config priorities, then catalogue priority. */
  order() {
    const priorities = this.config?.routing?.priorities && typeof this.config.routing.priorities === 'object' ? this.config.routing.priorities : {};
    const list = this.definitions().filter((d) => this.gateway(d.id));
    return list
      .sort((a, b) => {
        const pa = Number(priorities[a.id] ?? a.priority ?? 100);
        const pb = Number(priorities[b.id] ?? b.priority ?? 100);
        return (Number.isFinite(pa) ? pa : 100) - (Number.isFinite(pb) ? pb : 100) || a.id.localeCompare(b.id);
      })
      .map((d) => d.id);
  }

  /** All known models, optionally filtered. */
  models({ provider = null, capability = null, query = '', free = null, availableOnly = false } = {}) {
    const out = [];
    const q = String(query || '').trim().toLowerCase();
    for (const def of this.definitions()) {
      if (provider && def.id !== provider) continue;
      const gw = this.gateway(def.id);
      if (availableOnly && !gw) continue;
      const discovered = this.modelCache.get(def.id) || [];
      const byId = new Map();
      for (const m of def.models || []) byId.set(m.id, { ...m, provider: def.id, providerName: def.name });
      for (const m of discovered) {
        const prev = byId.get(m.id);
        byId.set(m.id, prev
          ? {
              ...prev,
              ...m,
              context: m.context ?? prev.context,
              maxOutput: m.maxOutput ?? prev.maxOutput,
              free: m.free ?? prev.free,
              capabilities: { ...(prev.capabilities || {}), ...(m.capabilities || {}) },
              provider: def.id,
              providerName: def.name,
            }
          : { ...m, provider: def.id, providerName: def.name });
      }
      for (const m of byId.values()) {
        if (capability && !m.capabilities?.[capability]) continue;
        if (free === true && m.free !== true) continue;
        if (free === false && m.free === true) continue;
        if (availableOnly && m.available === false) continue;
        if (q && !`${m.id} ${m.name} ${def.id} ${def.name}`.toLowerCase().includes(q)) continue;
        out.push({ ...m, gatewayAvailable: Boolean(gw) });
      }
    }
    return out.sort((a, b) => a.provider.localeCompare(b.provider) || a.id.localeCompare(b.id));
  }

  status(id, { router = null } = {}) {
    const def = this.definition(id);
    if (!def) return { id, status: STATUS.UNVERIFIED, reason: 'unknown provider' };
    const auth = this.auth(def);
    const circuitOpen = router?.healthSnapshot ? Boolean(router.healthSnapshot().find((h) => h.name === id)?.circuitOpen) : false;
    let status = this.usage.status(id, {
      quota: def.quota || {},
      auth,
      circuitOpen,
      discontinued: isDiscontinued(def),
      restricted: isRestricted(def),
      unverified: isUnverified(def),
    });
    if (def.adapter === 'none') status = isDiscontinued(def) ? STATUS.DISCONTINUED : isRestricted(def) ? STATUS.RESTRICTED : STATUS.UNVERIFIED;
    if (this.isEnabled(def)) {
      if (this.gateway(id)) {
        if (status === STATUS.REQUIRES_API_KEY || status === STATUS.UNVERIFIED) status = STATUS.AVAILABLE;
      } else if (auth.required && !auth.present) {
        status = STATUS.REQUIRES_API_KEY;
      } else {
        status = STATUS.TEMPORARILY_UNAVAILABLE;
      }
    }
    const safeAuth = {
      required: auth.required,
      present: auth.present,
      source: auth.source,
      missing: [...(auth.missing || [])],
      status: auth.status,
    };
    return {
      id,
      name: def.name,
      status,
      enabled: this.isEnabled(def),
      auth: safeAuth,
      free: def.free,
      modelCount: this.models({ provider: id }).length,
      quota: def.quota || {},
      usage: this.usage.snapshot(id),
      docsUrl: def.docsUrl || '',
      lastVerified: def.lastVerified || '',
      lastCheckAt: this.usage.snapshot(id)?.lastCheckAt || '',
      error: this.lastErrors.get(id) || null,
      privacy: def.privacy || {},
      restrictions: def.restrictions || '',
    };
  }

  statusRows({ router = null } = {}) {
    return this.definitions().map((d) => this.status(d.id, { router }));
  }

  /** Live probe: model list + a tiny chat when the provider has a text model. */
  async probe(id, { router = null, timeoutMs = 15000, model = null, force = true } = {}) {
    const def = this.definition(id);
    if (!def) return { id, ok: false, status: STATUS.UNVERIFIED, error: 'unknown provider' };
    const auth = this.auth(def);
    if (def.auth === 'required' && !auth.present) {
      this.usage.noteProbe(id, { ok: false, error: 'credential missing' });
      return { id, ok: false, status: STATUS.REQUIRES_API_KEY, error: `missing ${def.envKeys.join(' or ')}` };
    }
    if (isDiscontinued(def)) return { id, ok: false, status: STATUS.DISCONTINUED, error: 'provider discontinued' };
    const gw = this.gateway(id, { force });
    if (!gw) {
      const status = this.status(id, { router }).status;
      return { id, ok: false, status, error: this.lastErrors.get(id) || 'no gateway' };
    }
    const t0 = this.now();
    try {
      let models = [];
      if (typeof gw.listModels === 'function') {
        models = await gw.listModels({ timeoutMs, force: true });
        if (models.length) this.modelCache.set(id, models);
      }
      const isText = (m) => m.capabilities?.text !== false && m.capabilities?.embeddings !== true && m.available !== false;
      const isPlain = (m) => !/reason|thinking|omni|qwq|-r1\b/i.test(String(m.id || ''));
      const textModel =
        model ||
        models.find((m) => m.free === true && isText(m) && isPlain(m))?.id ||
        models.find((m) => m.free === true && isText(m))?.id ||
        (def.models || []).find((m) => m.free === true && isText(m))?.id ||
        models.find((m) => isText(m))?.id ||
        (def.models || []).find((m) => isText(m))?.id ||
        null;
      let out = null;
      if (textModel && typeof gw.chat === 'function') {
        // Legacy adapters own their rotation, but a probe must not spend the
        // whole budget on a reasoning model that never emits content. Prefer
        // a plain free model and give reasoning models enough room to finish.
        const probeOpts = { maxTokens: def.adapter === 'legacy' ? 256 : 16, timeoutMs, model: textModel };
        out = await Promise.race([
          gw.chat([{ role: 'user', content: 'Reply with exactly: BUDDY_OK' }], probeOpts),
          new Promise((_, rej) => setTimeout(() => rej(new Error(`probe timeout ${timeoutMs}ms`)), timeoutMs + 500)),
        ]);
      }
      const ok = Boolean(out?.text && String(out.text).trim()) || Boolean(out?.toolCalls?.length) || (!textModel && models.length > 0);
      this.usage.noteProbe(id, { ok, error: ok ? '' : 'empty probe reply', model: out?.model || textModel });
      return {
        id,
        ok,
        status: ok ? STATUS.AVAILABLE : STATUS.TEMPORARILY_UNAVAILABLE,
        model: out?.model || textModel,
        latencyMs: this.now() - t0,
        models: models.length,
        error: ok ? null : 'empty probe reply',
      };
    } catch (e) {
      const status =
        e?.code === 'AUTH_REQUIRED' ? STATUS.AUTHENTICATION_REQUIRED
        : e?.code === 'RATE_LIMITED' || e instanceof Error && /429|rate/i.test(e.message) ? STATUS.RATE_LIMITED
        : STATUS.TEMPORARILY_UNAVAILABLE;
      this.usage.noteProbe(id, { ok: false, error: e.message || String(e) });
      if (e?.code === 'AUTH_REQUIRED') this.usage.noteAuthFailure(id, { error: e.message });
      return { id, ok: false, status, latencyMs: this.now() - t0, error: e.message || String(e) };
    }
  }

  async probeAll({ router = null, onlyKeyless = false, timeoutMs = 15000 } = {}) {
    const defs = this.definitions().filter((d) => {
      if (d.adapter === 'none' || isDiscontinued(d)) return false;
      if (!this.isEnabled(d)) return false;
      if (onlyKeyless && d.auth === 'required') return false;
      return true;
    });
    const out = [];
    for (const d of defs) out.push(await this.probe(d.id, { router, timeoutMs }));
    return out;
  }

  /** Persist an explicit enable/disable choice for this workspace. */
  setEnabled(id, enabled) {
    const def = this.definition(id);
    if (!def) throw new Error(`unknown provider: ${id}`);
    if (enabled && !def.builtin && def.verified !== true) {
      throw new Error(`${id} is unverified; run \`buddy providers verify ${id}\` before enabling it`);
    }
    if (enabled && isDiscontinued(def)) throw new Error(`${id} is discontinued`);
    const settings = loadSettings(this.root);
    settings.providers = settings.providers && typeof settings.providers === 'object' ? settings.providers : {};
    settings.providers[id] = { ...(settings.providers[id] || {}), enabled: Boolean(enabled), updatedAt: new Date().toISOString() };
    if (!saveSettings(this.root, settings)) throw new Error(`could not write ${paths.settings(this.root)}`);
    this.gatewayCache.delete(id);
    return true;
  }
}

export function buildProviderRegistry({ root = process.cwd(), config = {}, legacyGateways = new Map(), usage = null } = {}) {
  return new ProviderRegistry({ root, config, legacyGateways, usage });
}

export function providerView(registry, id, { router = null } = {}) {
  const def = registry.definition(id);
  if (!def) return null;
  const models = registry.models({ provider: id });
  return { ...publicProvider(def), ...registry.status(id, { router }), models, modelCount: models.length };
}
