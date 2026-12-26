// pollinations.js — Pollinations.ai text API, keyless anonymous tier.
//   POST {base}/openai  {"model":"openai","messages":[...]}
// Anonymous tier: ~1 request / 30s per IP. On FREE_LIMIT the API answers 402
// with "Retry after Ns" — we surface that as RateLimitError so the router
// parks Pollinations for exactly that long and moves on. Verified 2026-10-25.
// Vision-capable (v0.13.3): the openai endpoint accepts image_url content
// parts — this is Buddy's default path for screenshot/@image.png input.
import { RateLimitError, BuddyError } from '../../util.js';
import { extractUsage, gwCtxLimit } from '../usage.js';
import { fetchStreaming, openAIStreamOrBuffer, readBodyCapped } from '../sse.js';

const STREAM_IDLE_MS = 45000;

// Anonymous tier is the tightest window in the chain: the free Classic API
// rejects prompts over 16,000 characters (~4k tokens). Overridable via
// gateways.pollinations.ctxLimit in buddy.config.json.
const DEFAULT_CTX_LIMIT = 4000;

// The anonymous tier rotates aliases faster than the catalogue can follow.
// `openai`, `openai-fast` and the GPT-6 Luna id all resolve to the same free
// Classic model today; normalize every historical spelling to `openai` so a
// stale catalogue row cannot turn a healthy gateway into a 400.
const FREE_ALIASES = new Set(['openai', 'openai-fast', 'openai/gpt-6-luna:classic', 'gpt-6-luna-classic']);

export function normalizePollinationsModel(model) {
  const m = String(model || '').trim();
  return FREE_ALIASES.has(m) || /gpt-6-luna/i.test(m) ? 'openai' : (m || 'openai');
}

export function createPollinationsGateway(cfg, timeouts) {
  const models = Array.isArray(cfg.models) && cfg.models.length ? cfg.models : ['openai'];
  return {
    name: 'pollinations',
    ctxLimit: gwCtxLimit(cfg, DEFAULT_CTX_LIMIT),
    vision: cfg.vision !== false,
    async chat(messages, { maxTokens = 2048, temperature = 0.2, timeoutMs = timeouts.chatMs, model, onDelta = null } = {}) {
      const m = normalizePollinationsModel(model || models[0]);
      const wantsStream = typeof onDelta === 'function';
      let res, aborter;
      try {
        const init = {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
          },
          body: JSON.stringify({
            model: m,
            messages,
            max_tokens: maxTokens,
            temperature,
            stream: wantsStream,
            ...(wantsStream ? { stream_options: { include_usage: true } } : {}),
          }),
        };
        if (wantsStream) {
          ({ res, aborter } = await fetchStreaming(`${cfg.baseUrl}/openai`, init, { timeoutMs }));
        } else {
          ({ res, aborter } = await fetchStreaming(`${cfg.baseUrl}/openai`, init, { timeoutMs }));
        }
      } catch (e) {
        throw new BuddyError(`pollinations: network error: ${e.message}`, { code: 'NETWORK', cause: e });
      }

      if (res.status === 429 || res.status === 402) {
        const body = await res.text().catch(() => '');
        let waitS = Number(res.headers.get('retry-after')) || 35;
        const parsed = body.match(/retry after (\d+)s/i) || body.match(/"retry after (\d+)/i);
        if (parsed) waitS = Number(parsed[1]) + 2;
        throw new RateLimitError(`pollinations: FREE_LIMIT (${waitS}s)`, { retryAfterMs: waitS * 1000, gateway: 'pollinations' });
      }
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new BuddyError(`pollinations: HTTP ${res.status} ${body.slice(0, 200)}`, { code: 'HTTP_' + res.status });
      }

      if (wantsStream) {
        const { text: sseText, usage: sseUsage, streamed, ttms, truncated } = await openAIStreamOrBuffer(res, onDelta, {
          idleMs: STREAM_IDLE_MS,
          totalMs: timeoutMs * 3,
          aborter, // v0.69.2: arm the idle/total watchdogs — without it a stalled stream hung forever
          firstPayloadMs: timeouts.firstPayloadMs ?? 60000,
        }).catch((e) => {
          throw new BuddyError(`pollinations: stream error: ${e.message}`, { code: 'NETWORK', cause: e });
        });
        if (typeof sseText === 'string' && sseText.trim()) {
          const out = { text: sseText, model: m, gateway: 'pollinations', usage: sseUsage }; // normalized by the stream reader
          if (streamed) {
            out.streamed = true;
            if (ttms != null) out.ttms = ttms;
          }
          if (truncated) out.truncated = true; // finish_reason 'length' (v0.63.0)
          return out;
        }
        throw new BuddyError('pollinations: empty response', { code: 'EMPTY_RESPONSE' });
      }

      const raw = await readBodyCapped(res, aborter, timeouts.firstPayloadMs ?? 60000, true).catch(() => '');
      try {
        const json = JSON.parse(raw);
        const msg = json?.choices?.[0]?.message;
        const text = typeof msg?.content === 'string' && msg.content.trim()
          ? msg.content
          : Array.isArray(msg?.content)
            ? msg.content.map((p) => p?.text || '').join('').trim()
            : null;
        // finish_reason 'length' = cut off on max_tokens (v0.63.0)
        if (text)
          return { text, model: json?.model || m, gateway: 'pollinations', usage: extractUsage(json), ...(json?.choices?.[0]?.finish_reason === 'length' ? { truncated: true } : {}) };
        if (typeof json === 'string' && json.trim()) return { text: json, model: m, gateway: 'pollinations' };
        throw new BuddyError('pollinations: empty response', { code: 'EMPTY_RESPONSE', data: json });
      } catch (e) {
        if (e instanceof BuddyError) throw e;
        // Plain-text responses are valid on the simple endpoint.
        if (raw.trim()) return { text: raw.trim(), model: m, gateway: 'pollinations' };
        throw new BuddyError('pollinations: unparsable response', { code: 'UNPARSABLE' });
      }
    },
  };
}
