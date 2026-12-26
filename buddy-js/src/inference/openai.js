// openai.js — one adapter for every OpenAI-compatible provider.
//
// The adapter is deliberately capability-honest: it forwards tools, structured
// output, vision parts and embeddings only when the caller asks and the
// provider/model advertises support. It never invents a model list or a
// successful reply. Streaming uses the same SSE reader as the existing brain
// gateways, so watchdogs and usage accounting stay consistent.

import { BuddyError, RateLimitError } from '../util.js';
import { extractUsage, estimateTokens } from '../brain/usage.js';
import { fetchStreaming, openAIStreamOrBuffer, readBodyCapped } from '../brain/sse.js';

const MODEL_TTL_MS = 10 * 60 * 1000;

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function bool(v) {
  return v === true;
}

/** Normalize the many model-list shapes into the catalogue shape. */
export function normalizeOpenAIModel(raw, def = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || raw.name || raw.model || '').trim();
  if (!id) return null;
  // Start from the model's own claims, not the provider's broadest claim.
  // A gateway that supports tools somewhere must not make every discovered
  // model look tool-capable; unknown capabilities stay false/unknown.
  const caps = { text: true, streaming: true, tools: false, structured: false, vision: false, embeddings: false, reasoning: false, coding: false };
  const reported = raw.capabilities && typeof raw.capabilities === 'object' ? raw.capabilities : {};
  const features = Array.isArray(raw.features) ? raw.features.map((f) => String(f).toLowerCase()) : [];
  if (reported.text === false) caps.text = false;
  if (reported.streaming === false) caps.streaming = false;
  if (reported.embeddings === true) caps.embeddings = true;
  if (bool(reported.tools) || bool(raw.supports_tools) || bool(raw.tool_calling) || bool(raw.tools)) caps.tools = true;
  if (bool(reported.vision) || bool(raw.supports_vision) || bool(raw.vision)) caps.vision = true;
  if (bool(reported.reasoning) || bool(raw.reasoning)) caps.reasoning = true;
  if (bool(reported.structured) || bool(reported.structured_output) || bool(raw.structured_output)) caps.structured = true;
  if (reported.coding === true) caps.coding = true;
  if (bool(raw.supports_streaming)) caps.streaming = true;
  if (features.includes('tools') || features.includes('tool-calling')) caps.tools = true;
  if (features.includes('vision') || features.includes('image')) caps.vision = true;
  if (features.includes('json-mode') || features.includes('json') || features.includes('structured-output')) caps.structured = true;
  if (Array.isArray(raw.supported_parameters)) {
    if (raw.supported_parameters.includes('tools')) caps.tools = true;
    if (raw.supported_parameters.includes('response_format')) caps.structured = true;
    if (raw.supported_parameters.includes('reasoning_effort')) caps.reasoning = true;
  }
  if (Array.isArray(raw.input_modalities) && raw.input_modalities.includes('image')) caps.vision = true;
  if (Array.isArray(raw.architecture?.input_modalities) && raw.architecture.input_modalities.includes('image')) caps.vision = true;
  if (Array.isArray(raw.output_modalities) && raw.output_modalities.includes('embedding')) {
    caps.embeddings = true;
    caps.text = false;
  }
  if (raw.type === 'embedding' || /embed/i.test(id)) caps.embeddings = true;
  if (/coder|code|codestral|devstral|qwen|deepseek|glm|nemotron|laguna|flint|north/i.test(id)) caps.coding = true;
  const context =
    num(raw.context_length) ||
    num(raw.context_window) ||
    num(raw.contextWindow) ||
    num(raw.max_context_length) ||
    num(raw.inputTokenLimit) ||
    num(raw.limits?.context) ||
    null;
  const maxOutput =
    num(raw.max_output) ||
    num(raw.maxOutput) ||
    num(raw.outputTokenLimit) ||
    num(raw.top_provider?.max_completion_tokens) ||
    null;
  let free = null;
  if (typeof raw.free === 'boolean') free = raw.free;
  else if (typeof raw.is_free === 'boolean') free = raw.is_free;
  else if (raw.billing_mode === 'free') free = true;
  else if (raw.billing_mode === 'paid') free = false;
  else if (raw.tier === 'free') free = true;
  else if (id.endsWith(':free')) free = true;
  const prices = [
    raw.pricing?.prompt,
    raw.pricing?.completion,
    raw.pricing?.input,
    raw.pricing?.output,
    raw.pricing?.request,
  ].map(Number).filter((n) => Number.isFinite(n));
  if (prices.length) {
    // A positive request fee makes a zero-token-price model paid too.
    if (prices.some((n) => n > 0)) free = false;
    else if (free == null) free = true;
  }
  return {
    id,
    name: raw.name || raw.display_name || raw.title || id,
    context,
    maxOutput,
    free,
    capabilities: caps,
    source: 'discovered',
    verified: true,
    available: raw.available !== false,
    description: raw.description || '',
  };
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => (typeof p === 'string' ? p : p?.type === 'text' ? p.text : ''))
      .filter(Boolean)
      .join('');
  }
  return '';
}

/**
 * Build an OpenAI-compatible gateway adapter.
 * @param {object} def provider definition from catalog.js
 * @param {object} cfg runtime config { baseUrl, apiKey, headers, models, ctxLimit, name, accountId }
 * @param {object} timeouts { chatMs, httpMs, firstPayloadMs }
 */
export function createOpenAICompatibleGateway(def, cfg, timeouts = {}) {
  const name = cfg.name || def.id;
  const baseUrl = String(cfg.baseUrl || def.baseUrl || '').replace(/\/+$/, '');
  if (!baseUrl) throw new BuddyError(`${name}: no baseUrl configured`, { code: 'CONFIG' });
  const configuredModels = Array.isArray(cfg.models) ? cfg.models.filter(Boolean) : [];
  const configuredCtx = num(cfg.ctxLimit);
  const modelCache = { at: 0, models: [] };
  let activeModels = configuredModels.slice();

  const headers = () => {
    const h = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(cfg.headers || {}),
    };
    if (cfg.apiKey) h.authorization = `Bearer ${cfg.apiKey}`;
    return h;
  };

  const listModels = async ({ timeoutMs = timeouts.httpMs || 30000, force = false } = {}) => {
    if (!force && modelCache.models.length && Date.now() - modelCache.at < MODEL_TTL_MS) return modelCache.models;
    let res, aborter;
    try {
      ({ res, aborter } = await fetchStreaming(`${baseUrl}/models`, { headers: headers() }, { timeoutMs }));
    } catch (e) {
      throw new BuddyError(`${name}: model list network error: ${e.message}`, { code: 'NETWORK', cause: e });
    }
    if (res.status === 401 || res.status === 403) {
      throw new BuddyError(`${name}: authentication required (HTTP ${res.status})`, { code: 'AUTH_REQUIRED' });
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new BuddyError(`${name}: model list HTTP ${res.status} ${body.slice(0, 160)}`, { code: `HTTP_${res.status}` });
    }
    const json = await readBodyCapped(res, aborter, timeouts.firstPayloadMs || 60000).catch(() => null);
    const rows = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : Array.isArray(json) ? json : [];
    const models = rows.map((r) => normalizeOpenAIModel(r, def)).filter(Boolean);
    modelCache.at = Date.now();
    modelCache.models = models;
    if (models.length) activeModels = models.map((m) => m.id);
    return models;
  };

  const modelInfo = (id) => modelCache.models.find((m) => m.id === id) || (def.models || []).find((m) => m.id === id) || null;

  const supports = (feature, modelId = null) => {
    if (!modelId) return feature === 'text' || feature === 'streaming';
    const info = modelInfo(modelId);
    return Boolean(info?.capabilities?.[feature]);
  };

  const hasImages = (messages) => (Array.isArray(messages) ? messages : []).some(
    (m) => Array.isArray(m?.content) && m.content.some((p) => p?.type === 'image_url')
  );

  const pickModel = async (requested, { needsTools = false, needsVision = false, needsStructured = false } = {}) => {
    if (requested && requested !== 'auto') return requested;
    if (cfg.model && cfg.model !== 'auto') return cfg.model;
    if (configuredModels.length && !modelCache.models.length) return configuredModels[0];
    if (!activeModels.length) await listModels().catch(() => []);
    if (!activeModels.length) throw new BuddyError(`${name}: no models configured or discovered`, { code: 'NO_MODELS' });
    const info = (id) => modelInfo(id);
    const text = activeModels.filter((id) => info(id)?.capabilities?.text !== false);
    const free = text.filter((id) => info(id)?.free === true);
    const pool = free.length ? free : text.length ? text : activeModels;
    const wanted = (id) => {
      const c = info(id)?.capabilities || {};
      if (needsTools && !c.tools) return false;
      if (needsVision && !c.vision) return false;
      if (needsStructured && !c.structured) return false;
      return true;
    };
    const capable = pool.filter(wanted);
    const fallback = capable.length ? capable : pool;
    const tool = fallback.find((id) => info(id)?.capabilities?.tools);
    return tool || fallback[0];
  };

  const chat = async (messages, opts = {}) => {
    const {
      maxTokens = 2048,
      temperature = 0.2,
      timeoutMs = timeouts.chatMs || 150000,
      onDelta = null,
      tools = null,
      toolChoice = null,
      responseFormat = null,
      jsonSchema = null,
      model = null,
    } = opts;
    const wantsImages = hasImages(messages);
    const chosen = await pickModel(model, {
      needsTools: Array.isArray(tools) && tools.length > 0,
      needsVision: wantsImages,
      needsStructured: Boolean(jsonSchema || responseFormat),
    });
    if (wantsImages && modelInfo(chosen) && modelInfo(chosen).capabilities?.vision === false) {
      throw new BuddyError(`${name}: model ${chosen} does not support image input`, { code: 'UNSUPPORTED_CAPABILITY' });
    }
    if ((jsonSchema || responseFormat) && modelInfo(chosen) && modelInfo(chosen).capabilities?.structured === false) {
      throw new BuddyError(`${name}: model ${chosen} does not support structured output`, { code: 'UNSUPPORTED_CAPABILITY' });
    }
    const wantsStream = typeof onDelta === 'function';
    const body = {
      model: chosen,
      messages,
      max_tokens: maxTokens,
      temperature,
      stream: wantsStream,
      ...(wantsStream ? { stream_options: { include_usage: true } } : {}),
    };
    const capabilityOmitted = [];
    if (Array.isArray(tools) && tools.length) {
      if (supports('tools', chosen)) {
        body.tools = tools;
        if (toolChoice) body.tool_choice = toolChoice;
      } else {
        capabilityOmitted.push('tools');
      }
    }
    if (jsonSchema) body.response_format = { type: 'json_schema', json_schema: jsonSchema };
    else if (responseFormat) body.response_format = responseFormat;

    let res, aborter;
    try {
      ({ res, aborter } = await fetchStreaming(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify(body),
      }, { timeoutMs }));
    } catch (e) {
      throw new BuddyError(`${name}: network error: ${e.message}`, { code: 'NETWORK', cause: e });
    }

    if (res.status === 401 || res.status === 403) {
      const text = await res.text().catch(() => '');
      throw new BuddyError(`${name}: authentication required (HTTP ${res.status}) ${text.slice(0, 120)}`, { code: 'AUTH_REQUIRED' });
    }
    if (res.status === 429 || res.status === 402) {
      const ra = Number(res.headers?.get?.('retry-after')) || 60;
      throw new RateLimitError(`${name}: HTTP ${res.status}`, { retryAfterMs: ra * 1000, gateway: name });
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const e = new BuddyError(`${name}: HTTP ${res.status} ${text.slice(0, 240)}`, { code: `HTTP_${res.status}` });
      if (res.status === 404 || /model.*(?:not found|does not exist|unavailable)|invalid model/i.test(text)) e.modelBad = true;
      throw e;
    }

    if (wantsStream) {
      const out = await openAIStreamOrBuffer(res, onDelta, {
        idleMs: 45000,
        totalMs: timeoutMs * 3,
        aborter,
        firstPayloadMs: timeouts.firstPayloadMs || 60000,
      }).catch((e) => {
        throw new BuddyError(`${name}: stream error: ${e.message}`, { code: 'NETWORK', cause: e });
      });
      const usage = normalizeUsage(out.usage);
      const streamedTools = Array.isArray(out.toolCalls) && out.toolCalls.length ? out.toolCalls : null;
      if ((typeof out.text === 'string' && out.text.trim()) || streamedTools) {
        return {
          text: typeof out.text === 'string' ? out.text : '',
          model: chosen,
          gateway: name,
          usage,
          streamed: Boolean(out.streamed),
          ttft: out.ttms ?? null,
          truncated: Boolean(out.truncated),
          toolCalls: streamedTools,
          finishReason: out.finish || null,
          ...(capabilityOmitted.length ? { capabilitiesOmitted: capabilityOmitted } : {}),
        };
      }
      throw new BuddyError(`${name}: empty response`, { code: 'EMPTY_RESPONSE' });
    }

    const json = await readBodyCapped(res, aborter, timeouts.firstPayloadMs || 60000).catch(() => null);
    if (!json) throw new BuddyError(`${name}: empty response body`, { code: 'EMPTY_RESPONSE' });
    const choice = json.choices?.[0] || {};
    const msg = choice.message || {};
    const text = contentText(msg.content).trim();
    const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : null;
    if (!text && !toolCalls?.length) {
      throw new BuddyError(`${name}: empty response`, { code: 'EMPTY_RESPONSE', data: json });
    }
    return {
      text,
      model: json.model || chosen,
      gateway: name,
      usage: extractUsage(json),
      streamed: false,
      ttft: null,
      truncated: choice.finish_reason === 'length',
      toolCalls,
      finishReason: choice.finish_reason || null,
      ...(capabilityOmitted.length ? { capabilitiesOmitted: capabilityOmitted } : {}),
    };
  };

  const embeddings = async (input, opts = {}) => {
    const model = opts.model || cfg.embeddingModel || configuredModels[0];
    if (!model) throw new BuddyError(`${name}: no embedding model configured`, { code: 'NO_MODELS' });
    if (modelInfo(model) && modelInfo(model).capabilities?.embeddings === false) {
      throw new BuddyError(`${name}: model ${model} does not support embeddings`, { code: 'UNSUPPORTED_CAPABILITY' });
    }
    let res, aborter;
    try {
      ({ res, aborter } = await fetchStreaming(`${baseUrl}/embeddings`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ model, input }),
      }, { timeoutMs: opts.timeoutMs || timeouts.httpMs || 30000 }));
    } catch (e) {
      throw new BuddyError(`${name}: embeddings network error: ${e.message}`, { code: 'NETWORK', cause: e });
    }
    if (res.status === 401 || res.status === 403) throw new BuddyError(`${name}: authentication required`, { code: 'AUTH_REQUIRED' });
    if (res.status === 429) {
      const ra = Number(res.headers?.get?.('retry-after')) || 60;
      throw new RateLimitError(`${name}: HTTP 429`, { retryAfterMs: ra * 1000, gateway: name });
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new BuddyError(`${name}: embeddings HTTP ${res.status} ${body.slice(0, 160)}`, { code: `HTTP_${res.status}` });
    }
    const json = await readBodyCapped(res, aborter, timeouts.firstPayloadMs || 60000).catch(() => null);
    const data = Array.isArray(json?.data) ? json.data : [];
    if (!data.length) throw new BuddyError(`${name}: embeddings returned no vectors`, { code: 'EMPTY_RESPONSE' });
    return { model: json.model || model, embeddings: data.map((d) => d.embedding), usage: extractUsage(json), dimensions: data[0]?.embedding?.length || null };
  };

  const ctxLimit =
    configuredCtx ||
    Math.max(0, ...(def.models || []).map((m) => Number(m.context) || 0)) ||
    null;

  return {
    name,
    provider: def.id,
    ctxLimit,
    vision: Boolean(def.capabilities?.vision),
    supports,
    listModels,
    modelInfo,
    chat,
    embeddings,
    get models() {
      return activeModels;
    },
  };
}

export function normalizeUsage(raw) {
  if (!raw) return null;
  if (Number.isFinite(raw.promptTokens) || Number.isFinite(raw.completionTokens)) return raw;
  return extractUsage({ usage: raw }) || null;
}

/** Estimate usage when a provider reports none. Clearly labelled by callers. */
export function estimateUsage(messages, text) {
  const chars = (Array.isArray(messages) ? messages : []).reduce((n, m) => n + String(m?.content ?? '').length, 0);
  const promptTokens = estimateTokens(chars);
  const completionTokens = estimateTokens(String(text || '').length);
  return { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens, estimated: true };
}
