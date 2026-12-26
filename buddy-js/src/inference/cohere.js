// cohere.js — Cohere adapter.
//
// Chat uses Cohere's OpenAI-compatibility endpoint. Model discovery and
// embeddings use the native v1 API (Cohere's compatibility layer does not
// expose the full model metadata or the embedding shape).

import { BuddyError, RateLimitError } from '../util.js';
import { fetchStreaming, readBodyCapped } from '../brain/sse.js';
import { createOpenAICompatibleGateway, normalizeOpenAIModel } from './openai.js';

const MODEL_TTL_MS = 10 * 60 * 1000;

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function createCohereGateway(def, cfg, timeouts = {}) {
  if (!cfg.apiKey) throw new BuddyError('cohere: API key required', { code: 'AUTH_REQUIRED' });
  const baseUrl = String(cfg.baseUrl || def.baseUrl || 'https://api.cohere.com/compatibility/v1').replace(/\/+$/, '');
  const nativeBase = String(cfg.nativeBaseUrl || def.nativeBaseUrl || 'https://api.cohere.com/v1').replace(/\/+$/, '');
  const seedModels = Array.isArray(cfg.models) && cfg.models.length ? cfg.models : (def.models || []).map((m) => m.id);
  const inner = createOpenAICompatibleGateway(def, { ...cfg, baseUrl, models: seedModels }, timeouts);
  const cache = { at: 0, models: [] };
  const headers = { authorization: `Bearer ${cfg.apiKey}` };

  const listModels = async ({ force = false, timeoutMs = timeouts.httpMs || 30000 } = {}) => {
    if (!force && cache.models.length && Date.now() - cache.at < MODEL_TTL_MS) return cache.models;
    let res, aborter;
    try {
      ({ res, aborter } = await fetchStreaming(`${nativeBase}/models?page_size=1000`, { headers }, { timeoutMs }));
    } catch (e) {
      throw new BuddyError(`cohere: model list network error: ${e.message}`, { code: 'NETWORK', cause: e });
    }
    if (res.status === 401 || res.status === 403) throw new BuddyError('cohere: authentication required', { code: 'AUTH_REQUIRED' });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new BuddyError(`cohere: model list HTTP ${res.status} ${body.slice(0, 160)}`, { code: `HTTP_${res.status}` });
    }
    const json = await readBodyCapped(res, aborter, timeouts.firstPayloadMs || 60000).catch(() => null);
    const rows = Array.isArray(json?.models) ? json.models : [];
    const models = rows
      .map((r) => {
        const id = String(r.name || r.id || '').trim();
        if (!id) return null;
        const endpoints = Array.isArray(r.endpoints) ? r.endpoints : [];
        const caps = { ...(def.capabilities || {}) };
        if (endpoints.length && !endpoints.includes('chat')) caps.text = false;
        if (endpoints.includes('embed')) {
          caps.embeddings = true;
          caps.text = false;
        }
        if (/vision/i.test(id)) caps.vision = true;
        if (/command|north/i.test(id)) caps.tools = true;
        return normalizeOpenAIModel({
          id,
          name: id,
          description: r.description || '',
          context_length: num(r.context_length),
          free: /command|north/i.test(id) ? true : null,
          capabilities: caps,
          available: true,
        }, def);
      })
      .filter(Boolean);
    cache.at = Date.now();
    cache.models = models;
    return models;
  };

  const modelInfo = (id) => cache.models.find((m) => m.id === id) || (def.models || []).find((m) => m.id === id) || null;
  const supports = (feature, modelId = null) => Boolean((modelInfo(modelId)?.capabilities || def.capabilities || {})[feature]);

  const embeddings = async (input, opts = {}) => {
    const model = opts.model || cfg.embeddingModel || 'embed-english-v3.0';
    const texts = Array.isArray(input) ? input : [input];
    let res, aborter;
    try {
      ({ res, aborter } = await fetchStreaming(`${nativeBase}/embed`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ texts, model, input_type: opts.inputType || 'search_document', embedding_types: ['float'] }),
      }, { timeoutMs: opts.timeoutMs || timeouts.httpMs || 30000 }));
    } catch (e) {
      throw new BuddyError(`cohere: embeddings network error: ${e.message}`, { code: 'NETWORK', cause: e });
    }
    if (res.status === 401 || res.status === 403) throw new BuddyError('cohere: authentication required', { code: 'AUTH_REQUIRED' });
    if (res.status === 429) throw new RateLimitError('cohere: embeddings HTTP 429', { retryAfterMs: 60000, gateway: 'cohere' });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new BuddyError(`cohere: embeddings HTTP ${res.status} ${body.slice(0, 160)}`, { code: `HTTP_${res.status}` });
    }
    const json = await readBodyCapped(res, aborter, timeouts.firstPayloadMs || 60000).catch(() => null);
    const vectors = Array.isArray(json?.embeddings?.float) ? json.embeddings.float : Array.isArray(json?.embeddings) ? json.embeddings : null;
    if (!vectors?.length) throw new BuddyError('cohere: embeddings returned no vectors', { code: 'EMPTY_RESPONSE' });
    return { model, embeddings: vectors, dimensions: vectors[0]?.length || null, usage: null };
  };

  return {
    ...inner,
    provider: 'cohere',
    name: 'cohere',
    listModels,
    modelInfo,
    supports,
    embeddings,
    vision: true,
    ctxLimit: Math.max(0, ...(def.models || []).map((m) => Number(m.context) || 0)) || null,
  };
}
