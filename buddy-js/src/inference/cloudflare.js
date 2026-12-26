// cloudflare.js — Cloudflare Workers AI adapter.
//
// Chat uses the account-scoped OpenAI-compatible endpoint. The native
// /ai/models/search endpoint supplies the catalogue, and native /ai/run is used
// for embeddings because the compatibility layer does not expose them.

import { BuddyError, RateLimitError } from '../util.js';
import { fetchStreaming, readBodyCapped } from '../brain/sse.js';
import { createOpenAICompatibleGateway, normalizeOpenAIModel } from './openai.js';

const MODEL_TTL_MS = 10 * 60 * 1000;

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function withAccount(url, accountId) {
  return String(url || '').replace('{account_id}', encodeURIComponent(accountId || ''));
}

export function createCloudflareGateway(def, cfg, timeouts = {}) {
  const accountId = cfg.accountId;
  if (!cfg.apiKey || !accountId) throw new BuddyError('cloudflare: API token and account id required', { code: 'AUTH_REQUIRED' });
  const baseUrl = withAccount(cfg.baseUrl || def.baseUrl, accountId).replace(/\/+$/, '');
  const nativeBase = withAccount(cfg.nativeBaseUrl || def.nativeBaseUrl, accountId).replace(/\/+$/, '');
  const seedModels = Array.isArray(cfg.models) && cfg.models.length ? cfg.models : (def.models || []).map((m) => m.id);
  const inner = createOpenAICompatibleGateway(def, { ...cfg, baseUrl, models: seedModels }, timeouts);
  const cache = { at: 0, models: [] };
  const headers = { authorization: `Bearer ${cfg.apiKey}` };

  const listModels = async ({ force = false, timeoutMs = timeouts.httpMs || 30000 } = {}) => {
    if (!force && cache.models.length && Date.now() - cache.at < MODEL_TTL_MS) return cache.models;
    let res, aborter;
    try {
      ({ res, aborter } = await fetchStreaming(`${nativeBase}/models/search?per_page=100`, { headers }, { timeoutMs }));
    } catch (e) {
      throw new BuddyError(`cloudflare: model list network error: ${e.message}`, { code: 'NETWORK', cause: e });
    }
    if (res.status === 401 || res.status === 403) throw new BuddyError('cloudflare: authentication required', { code: 'AUTH_REQUIRED' });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new BuddyError(`cloudflare: model list HTTP ${res.status} ${body.slice(0, 160)}`, { code: `HTTP_${res.status}` });
    }
    const json = await readBodyCapped(res, aborter, timeouts.firstPayloadMs || 60000).catch(() => null);
    const rows = Array.isArray(json?.result) ? json.result : Array.isArray(json?.models) ? json.models : [];
    const models = rows
      .map((r) => {
        const id = String(r.name || r.id || '').trim();
        if (!id) return null;
        const task = String(r.task?.name || r.task || r.description || '').toLowerCase();
        const props = r.properties && typeof r.properties === 'object' ? r.properties : {};
        const caps = { ...(def.capabilities || {}), tools: false };
        if (/embedding|embed/i.test(task) || /bge|embed/i.test(id)) {
          caps.embeddings = true;
          caps.text = false;
          caps.streaming = false;
        }
        if (/vision|image-to-text|image understanding/i.test(task)) caps.vision = true;
        if (/coder|code|qwen|llama|deepseek|glm|mistral/i.test(id)) caps.coding = true;
        return normalizeOpenAIModel({
          id,
          name: r.display_name || r.name || id,
          description: r.description || '',
          context_length: num(props.max_input_tokens) || num(props.context_length),
          max_output: num(props.max_output_tokens),
          free: true,
          capabilities: caps,
          available: true,
        }, { ...def, capabilities: caps });
      })
      .filter(Boolean);
    cache.at = Date.now();
    cache.models = models;
    return models;
  };

  const modelInfo = (id) => cache.models.find((m) => m.id === id) || (def.models || []).find((m) => m.id === id) || null;
  const supports = (feature, modelId = null) => Boolean((modelInfo(modelId)?.capabilities || def.capabilities || {})[feature]);

  const embeddings = async (input, opts = {}) => {
    const model = opts.model || cfg.embeddingModel || '@cf/baai/bge-base-en-v1.5';
    const inputs = Array.isArray(input) ? input : [input];
    let res, aborter;
    try {
      ({ res, aborter } = await fetchStreaming(`${nativeBase}/run/${model}`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ text: inputs }),
      }, { timeoutMs: opts.timeoutMs || timeouts.httpMs || 30000 }));
    } catch (e) {
      throw new BuddyError(`cloudflare: embeddings network error: ${e.message}`, { code: 'NETWORK', cause: e });
    }
    if (res.status === 401 || res.status === 403) throw new BuddyError('cloudflare: authentication required', { code: 'AUTH_REQUIRED' });
    if (res.status === 429) throw new RateLimitError('cloudflare: embeddings HTTP 429', { retryAfterMs: 60000, gateway: 'cloudflare' });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new BuddyError(`cloudflare: embeddings HTTP ${res.status} ${body.slice(0, 160)}`, { code: `HTTP_${res.status}` });
    }
    const json = await readBodyCapped(res, aborter, timeouts.firstPayloadMs || 60000).catch(() => null);
    const result = json?.result || json;
    const vectors = Array.isArray(result?.data) ? result.data : Array.isArray(result?.embeddings) ? result.embeddings : null;
    if (!vectors?.length) throw new BuddyError('cloudflare: embeddings returned no vectors', { code: 'EMPTY_RESPONSE' });
    return { model, embeddings: vectors, dimensions: vectors[0]?.length || null, usage: null };
  };

  return {
    ...inner,
    provider: 'cloudflare',
    name: 'cloudflare',
    listModels,
    modelInfo,
    supports,
    embeddings,
    vision: true,
    ctxLimit: Math.max(0, ...(def.models || []).map((m) => Number(m.context) || 0)) || null,
  };
}
