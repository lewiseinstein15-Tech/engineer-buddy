// gemini.js — Google AI Studio adapter.
//
// Chat uses Gemini's OpenAI-compatibility endpoint so the shared OpenAI
// adapter, streaming reader and tool/vision handling apply unchanged. Model
// discovery and embeddings use the native v1beta API because those endpoints
// expose context limits and vector operations the compatibility layer does not.

import { BuddyError, RateLimitError } from '../util.js';
import { fetchStreaming, readBodyCapped } from '../brain/sse.js';
import { createOpenAICompatibleGateway, normalizeOpenAIModel } from './openai.js';

const MODEL_TTL_MS = 10 * 60 * 1000;

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function createGeminiGateway(def, cfg, timeouts = {}) {
  const baseUrl = String(cfg.baseUrl || def.baseUrl || '').replace(/\/+$/, '');
  const nativeBase = String(cfg.nativeBaseUrl || def.nativeBaseUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
  const key = cfg.apiKey;
  if (!key) throw new BuddyError('gemini: API key required', { code: 'AUTH_REQUIRED' });
  const seedModels = Array.isArray(cfg.models) && cfg.models.length ? cfg.models : (def.models || []).map((m) => m.id);
  const inner = createOpenAICompatibleGateway(def, { ...cfg, baseUrl, models: seedModels }, timeouts);
  const cache = { at: 0, models: [] };

  const headers = { authorization: `Bearer ${key}`, 'x-goog-api-key': key };

  const listModels = async ({ force = false, timeoutMs = timeouts.httpMs || 30000 } = {}) => {
    if (!force && cache.models.length && Date.now() - cache.at < MODEL_TTL_MS) return cache.models;
    let res, aborter;
    try {
      ({ res, aborter } = await fetchStreaming(`${nativeBase}/models?pageSize=1000&key=${encodeURIComponent(key)}`, { headers }, { timeoutMs }));
    } catch (e) {
      throw new BuddyError(`gemini: model list network error: ${e.message}`, { code: 'NETWORK', cause: e });
    }
    if (res.status === 401 || res.status === 403) throw new BuddyError('gemini: authentication required', { code: 'AUTH_REQUIRED' });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new BuddyError(`gemini: model list HTTP ${res.status} ${body.slice(0, 160)}`, { code: `HTTP_${res.status}` });
    }
    const json = await readBodyCapped(res, aborter, timeouts.firstPayloadMs || 60000).catch(() => null);
    const rows = Array.isArray(json?.models) ? json.models : [];
    const models = rows
      .filter((m) => Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods.includes('generateContent') : true)
      .map((m) => {
        const id = String(m.name || '').replace(/^models\//, '');
        const caps = { ...(def.capabilities || {}) };
        const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
        if (methods.includes('embedContent')) {
          caps.embeddings = true;
          caps.text = false;
        }
        if (/gemini|gemma/i.test(id)) caps.vision = true;
        if (/gemini/i.test(id)) {
          caps.tools = true;
          caps.structured = true;
          caps.reasoning = true;
        }
        return normalizeOpenAIModel({
          id,
          name: m.displayName || id,
          description: m.description || '',
          context_length: num(m.inputTokenLimit),
          max_output: num(m.outputTokenLimit),
          free: /gemini-2\.5|gemini-2\.0|gemma/i.test(id) ? true : null,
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

  const supports = (feature, modelId = null) => {
    const info = modelId ? modelInfo(modelId) : null;
    return Boolean((info?.capabilities || def.capabilities || {})[feature]);
  };

  const embeddings = async (input, opts = {}) => {
    const model = String(opts.model || cfg.embeddingModel || 'text-embedding-004').replace(/^models\//, '');
    const inputs = Array.isArray(input) ? input : [input];
    if (inputs.length > 100) throw new BuddyError('gemini: embedding batch is capped at 100 inputs', { code: 'BAD_ARGS' });
    const vectors = [];
    for (const text of inputs) {
      let res, aborter;
      try {
        ({ res, aborter } = await fetchStreaming(`${nativeBase}/models/${encodeURIComponent(model)}:embedContent?key=${encodeURIComponent(key)}`, {
          method: 'POST',
          headers: { ...headers, 'content-type': 'application/json' },
          body: JSON.stringify({ content: { parts: [{ text: String(text) }] } }),
        }, { timeoutMs: opts.timeoutMs || timeouts.httpMs || 30000 }));
      } catch (e) {
        throw new BuddyError(`gemini: embeddings network error: ${e.message}`, { code: 'NETWORK', cause: e });
      }
      if (res.status === 401 || res.status === 403) throw new BuddyError('gemini: authentication required', { code: 'AUTH_REQUIRED' });
      if (res.status === 429) throw new RateLimitError('gemini: embeddings HTTP 429', { retryAfterMs: 60000, gateway: 'gemini' });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new BuddyError(`gemini: embeddings HTTP ${res.status} ${body.slice(0, 160)}`, { code: `HTTP_${res.status}` });
      }
      const json = await readBodyCapped(res, aborter, timeouts.firstPayloadMs || 60000).catch(() => null);
      const values = json?.embedding?.values;
      if (!Array.isArray(values)) throw new BuddyError('gemini: embeddings returned no vector', { code: 'EMPTY_RESPONSE' });
      vectors.push(values);
    }
    return { model, embeddings: vectors, dimensions: vectors[0]?.length || null, usage: null };
  };

  return {
    ...inner,
    provider: 'gemini',
    name: 'gemini',
    listModels,
    modelInfo,
    supports,
    embeddings,
    vision: true,
    ctxLimit: Math.max(0, ...(def.models || []).map((m) => Number(m.context) || 0)) || null,
  };
}
