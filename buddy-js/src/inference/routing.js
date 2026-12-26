// routing.js — task-aware model selection over the provider registry.
//
// The existing GatewayRouter already fails over, parks rate-limited providers
// and learns latency. This layer decides WHICH provider/model should lead for
// a given call, then hands the router a chain plus a per-provider model map.
// It is deliberately conservative:
//   - free providers lead unless the user explicitly allows paid ones
//   - a model is only eligible when its advertised capability matches
//   - quota-exhausted, auth-missing, circuit-open and restricted providers are
//     excluded instead of retried into a wall
//   - a manual pin is absolute; automatic scoring only orders the tail
//   - no candidate means an empty selection, never a fabricated one

import { estimateTokens } from '../brain/usage.js';
import { STATUS } from './catalog.js';

const CODING_RE = /\b(code|coding|implement|fix|bug|refactor|test|function|class|api|file|repo|commit|patch|error|stack trace|compile|lint|typescript|javascript|python|rust|java|golang|sql|css|html)\b/i;
const REASONING_RE = /\b(plan|design|architecture|analy[sz]e|reason|prove|research|compare|trade-?off|strategy|debug|root cause|investigate)\b/i;
const VISION_RE = /\b(image|screenshot|diagram|photo|visual|ocr|chart|pdf)\b/i;

export function hasImageParts(messages) {
  return (Array.isArray(messages) ? messages : []).some(
    (m) => Array.isArray(m?.content) && m.content.some((p) => p?.type === 'image_url')
  );
}

export function messageChars(messages) {
  return (Array.isArray(messages) ? messages : []).reduce((n, m) => {
    const c = m?.content;
    if (Array.isArray(c)) return n + c.reduce((k, p) => k + (p?.type === 'text' ? String(p.text || '').length : 0), 0);
    return n + String(c ?? '').length;
  }, 0);
}

/** Classify the call. Explicit `task` wins; otherwise inspect the last user text. */
export function classifyTask({ messages = [], task = '', hasImages = false, embeddings = false } = {}) {
  if (embeddings) return 'embeddings';
  if (hasImages || hasImageParts(messages)) return 'vision';
  if (typeof task === 'string' && task.trim()) {
    const t = task.trim().toLowerCase();
    if (/vision|image|screenshot/.test(t)) return 'vision';
    if (/code|coding|implement|fix|refactor|test/.test(t)) return 'coding';
    if (/reason|plan|design|analy|research/.test(t)) return 'reasoning';
    return 'general';
  }
  const text = (Array.isArray(messages) ? messages : [])
    .filter((m) => m?.role === 'user')
    .slice(-3)
    .map((m) => (typeof m.content === 'string' ? m.content : ''))
    .join('\n');
  if (VISION_RE.test(text)) return 'vision';
  if (CODING_RE.test(text)) return 'coding';
  if (REASONING_RE.test(text)) return 'reasoning';
  return 'general';
}

function modelFree(def, model) {
  if (typeof model?.free === 'boolean') return model.free;
  // Unknown pricing is not a free claim. A provider marked paid must never
  // make an unclassified model look free; a free provider with unknown
  // per-model pricing remains unknown (and earns no free bonus).
  return def?.free === false ? false : null;
}

function capOf(model, feature) {
  return Boolean(model?.capabilities?.[feature]);
}

/**
 * Score one provider/model pair. Returns { score, reasons, eligible }.
 * Negative-infinity-ish scores are represented by a large negative number so
 * sorting stays total and never throws.
 */
export function scoreCandidate({
  def,
  model,
  task = 'general',
  needsTools = false,
  minContext = 0,
  allowPaid = false,
  allowRestricted = false,
  pinnedProvider = null,
  pinnedModel = null,
  taskChain = null,
  priority = null,
  latencyMs = null,
  quotaOk = true,
  circuitOpen = false,
  authPresent = true,
} = {}) {
  const reasons = [];
  let score = 100;
  const hardFail = (why) => ({ score: -100000, reasons: [why], eligible: false });

  if (!model) return hardFail('no model');
  if (model.available === false) return hardFail('model marked unavailable');
  if (circuitOpen) return hardFail('provider circuit open');
  if (!authPresent) return hardFail('credential missing');
  if (!quotaOk) return hardFail('local quota exhausted');
  if (task === 'embeddings') {
    if (!capOf(model, 'embeddings')) return hardFail('model has no embeddings capability');
  } else {
    if (model.capabilities?.text === false) return hardFail('model is not a text model');
    if (task === 'vision' && !capOf(model, 'vision')) return hardFail('model has no vision capability');
    if (needsTools && !capOf(model, 'tools')) return hardFail('model has no tool capability');
    const ctx = Number(model.context) || 0;
    if (minContext && ctx && ctx < minContext) return hardFail(`context ${ctx} < required ${minContext}`);
  }
  const free = modelFree(def, model);
  if (free == null && !allowPaid) return hardFail('free/paid status unknown; allowPaid is off');
  if (free === false && !allowPaid) return hardFail('paid model; allowPaid is off');
  if (def.restrictions && !allowRestricted) return hardFail('provider is restricted');
  if (def.researchOnly) return hardFail('research-only provider');
  if (def.status === STATUS.DISCONTINUED) return hardFail('provider discontinued');
  if (def.status === STATUS.TEMPORARILY_UNAVAILABLE && !pinnedProvider) return hardFail('provider marked temporarily unavailable');
  if (def.status === STATUS.RESTRICTED && !allowRestricted) return hardFail('provider status is RESTRICTED');

  if (free === true) {
    score += 60;
    reasons.push('free');
  } else if (free === false) {
    reasons.push('paid');
  }

  if (task === 'coding') {
    if (capOf(model, 'coding')) {
      score += 45;
      reasons.push('coding');
    }
    if (capOf(model, 'reasoning')) {
      score += 10;
      reasons.push('reasoning');
    }
  } else if (task === 'reasoning') {
    if (capOf(model, 'reasoning')) {
      score += 45;
      reasons.push('reasoning');
    }
    if (capOf(model, 'coding')) score += 8;
  } else if (task === 'vision') {
    if (capOf(model, 'vision')) {
      score += 50;
      reasons.push('vision');
    }
  } else if (task === 'embeddings') {
    score += 30;
  } else {
    if (capOf(model, 'reasoning')) score += 8;
    if (capOf(model, 'coding')) score += 8;
  }

  if (needsTools && capOf(model, 'tools')) {
    score += 15;
    reasons.push('tools');
  }
  if (capOf(model, 'structured')) score += 5;
  const ctx = Number(model.context) || 0;
  if (ctx >= 1000000) score += 12;
  else if (ctx >= 200000) score += 8;
  else if (ctx >= 64000) score += 4;
  if (ctx) reasons.push(`${Math.round(ctx / 1000)}k ctx`);

  const p = Number(priority);
  if (Number.isFinite(p)) score -= Math.min(Math.max(p, 0), 500) / 10;
  if (Number.isFinite(latencyMs) && latencyMs > 0) score -= Math.min(40, latencyMs / 250);

  if (taskChain && Array.isArray(taskChain)) {
    const idx = taskChain.indexOf(def.id);
    if (idx >= 0) {
      score += 500 - idx * 10;
      reasons.push(`task chain #${idx + 1}`);
    }
  }
  if (pinnedProvider && def.id === pinnedProvider) {
    score += 1000;
    reasons.push('pinned provider');
  }
  if (pinnedModel && model.id === pinnedModel) {
    score += 1200;
    reasons.push('pinned model');
  }

  return { score, reasons, eligible: true };
}

export class InferenceRouter {
  constructor({ registry, config = {}, router = null } = {}) {
    this.registry = registry;
    this.config = config;
    this.router = router;
  }

  _health() {
    try {
      return new Map((this.router?.healthSnapshot?.() || []).map((h) => [h.name, h]));
    } catch {
      return new Map();
    }
  }

  _latency(provider) {
    try {
      const v = this.router?.latency?.get?.(provider);
      return Number.isFinite(v) ? v : null;
    } catch {
      return null;
    }
  }

  /** Select a chain and a model per provider for one call. */
  select({
    messages = [],
    task = '',
    hasImages = false,
    needsTools = false,
    embeddings = false,
    minContext = 0,
    chain = null,
    allowPaid = null,
    allowRestricted = null,
    pin = null,
    pinModel = null,
  } = {}) {
    const cfg = this.config?.routing || {};
    const effectiveTask = classifyTask({ messages, task, hasImages, embeddings });
    const allowPaidFinal = allowPaid ?? cfg.allowPaid === true;
    const allowRestrictedFinal = allowRestricted ?? cfg.allowRestricted === true;
    const pinnedProvider = pin || this.router?.pinned || null;
    const pinnedModel = pinModel || this.router?.pinnedModel || null;
    const health = this._health();
    const taskChain = Array.isArray(cfg.taskChains?.[effectiveTask]) ? cfg.taskChains[effectiveTask] : null;
    const priorities = cfg.priorities && typeof cfg.priorities === 'object' ? cfg.priorities : {};
    const estimated = estimateTokens(messageChars(messages));
    const requiredCtx = Math.max(Number(minContext) || 0, estimated);

    const allModels = this.registry?.models?.({ availableOnly: true }) || [];
    const byProvider = new Map();
    for (const m of allModels) {
      const def = this.registry.definition(m.provider);
      if (!def) continue;
      const gw = this.registry.gateway(m.provider);
      if (!gw) continue;
      const auth = this.registry.auth(def);
      const quotaOk = this.registry.usage.canAttempt(def.id, def.quota || {});
      const h = health.get(def.id);
      const liveStatus = this.registry.usage.status?.(def.id, {
        quota: def.quota || {},
        auth,
        circuitOpen: Boolean(h?.circuitOpen),
      });
      if (!pinnedProvider && [STATUS.TEMPORARILY_UNAVAILABLE, STATUS.AUTHENTICATION_REQUIRED, STATUS.RATE_LIMITED].includes(liveStatus)) continue;
      const scored = scoreCandidate({
        def,
        model: m,
        task: effectiveTask,
        needsTools,
        minContext: requiredCtx,
        allowPaid: allowPaidFinal,
        allowRestricted: allowRestrictedFinal,
        pinnedProvider,
        pinnedModel,
        taskChain,
        priority: priorities[def.id] ?? def.priority,
        latencyMs: this._latency(def.id),
        quotaOk,
        circuitOpen: Boolean(h?.circuitOpen),
        authPresent: auth.present || def.auth !== 'required',
      });
      if (!scored.eligible) continue;
      const prev = byProvider.get(def.id);
      if (!prev || scored.score > prev.score) {
        byProvider.set(def.id, { provider: def.id, model: m, ...scored, def });
      }
    }

    let selected = [...byProvider.values()].sort((a, b) => b.score - a.score);
    if (Array.isArray(chain) && chain.length) {
      const rank = new Map(chain.map((id, i) => [id, i]));
      selected.sort((a, b) => {
        const ra = rank.has(a.provider) ? rank.get(a.provider) : 10000 + a.score * -1;
        const rb = rank.has(b.provider) ? rank.get(b.provider) : 10000 + b.score * -1;
        return ra - rb;
      });
    }
    if (pinnedProvider) {
      const idx = selected.findIndex((s) => s.provider === pinnedProvider);
      if (idx > 0) {
        const [p] = selected.splice(idx, 1);
        selected.unshift(p);
      }
    }
    // Keep every eligible provider in the chain (after the preferred order)
    // so the existing router can still fail over without a second decision.
    const providerChain = selected.map((s) => s.provider);
    const models = Object.fromEntries(selected.map((s) => [s.provider, s.model.id]));
    return {
      task: effectiveTask,
      chain: providerChain,
      models,
      selected: selected.map((s) => ({
        provider: s.provider,
        model: s.model.id,
        score: Math.round(s.score),
        reasons: s.reasons,
        free: modelFree(s.def, s.model),
      })),
      requiredContext: requiredCtx,
      allowPaid: allowPaidFinal,
      reason: providerChain.length ? `${effectiveTask}: ${providerChain.slice(0, 3).join(' → ')}` : 'no eligible model',
    };
  }

  /** UI helper: the ranked candidates without making a call. */
  explain(args = {}) {
    const sel = this.select(args);
    return sel;
  }
}

export function buildInferenceRouter({ registry, config = {}, router = null } = {}) {
  return new InferenceRouter({ registry, config, router });
}
