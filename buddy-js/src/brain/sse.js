// sse.js — zero-dependency stream readers for chat gateway streaming (v0.28.0).
//
// The checklist §7 "streaming thought process" needs gateways that hand the
// TUI tokens AS THEY ARRIVE instead of one buffered blob. Three wire shapes
// exist in the chain today:
//   1. OpenAI-style SSE  (kilo / llm7 / pollinations `/openai`) —
//      `data: {"choices":[{"delta":{"content":"…"}}]}` lines + a final chunk
//      carrying `usage` (when stream_options.include_usage is honored) and
//      `data: [DONE]`.
//   2. Duck.ai SSE — same envelope, content at `message.content`.
//   3. Ollama NDJSON — one JSON object per line, `message.content` deltas,
//      final line with done:true + prompt_eval_count/eval_count.
//
// All readers are abort-safe: a watchdog aborts the fetch when no bytes
// arrive for `idleMs` (a stalled relay must not hang a turn — the old
// buffered path only capped time-to-headers, the body read was unbounded),
// plus an optional hard total cap. Aborts surface as BuddyError(NETWORK) so
// the router's failover treats them like any other transport failure.

import { BuddyError } from '../util.js';
import { extractUsage } from './usage.js';
import { Readable } from 'node:stream';

/**
 * Fetch for streaming chats: same headers-phase timeout contract as
 * fetchWithTimeout, but the AbortController is returned so the body readers
 * below can own the idle/total watchdogs on the SAME signal (the buffered
 * path never had a body cap — a stalled relay could hang a turn forever).
 * @returns {Promise<{res: Response, aborter: AbortController}>}
 */
export async function fetchStreaming(url, init = {}, { timeoutMs = 60000 } = {}) {
  const aborter = new AbortController();
  const timer = setTimeout(
    () => aborter.abort(new Error(`no response headers within ${timeoutMs}ms`)),
    timeoutMs
  );
  try {
    const res = await fetch(url, { ...init, signal: aborter.signal });
    return { res, aborter };
  } finally {
    clearTimeout(timer);
  }
}

/** Body iteration that works on every fetch body shape we can meet. */
function bodyIterator(body) {
  if (body && typeof body[Symbol.asyncIterator] === 'function') return body;
  return Readable.fromWeb(body);
}

/**
 * Yield decoded text chunks from a fetch Response body as they arrive.
 * @param {Response} res
 * @param {object} opts { idleMs=45000, totalMs=null, signal=null, aborter=null }
 *   aborter: AbortController whose .abort() the watchdog fires on stall.
 */
export async function* bodyChunks(res, { idleMs = 45000, totalMs = null, aborter = null } = {}) {
  if (!res.body) throw new BuddyError('gateway stream: response has no body', { code: 'NO_BODY' });
  const decoder = new TextDecoder();
  let idle = null;
  let total = null;
  const stop = () => {
    if (idle) clearTimeout(idle);
    if (total) clearTimeout(total);
    idle = total = null;
  };
  const stall = () => {
    stop();
    try {
      aborter?.abort(new Error(`stream stalled (no bytes for ${idleMs}ms)`));
    } catch { /* already aborted */ }
  };
  if (aborter) idle = setTimeout(stall, idleMs);
  if (totalMs) total = setTimeout(stall, totalMs);
  try {
    for await (const buf of bodyIterator(res.body)) {
      if (idle) { clearTimeout(idle); idle = setTimeout(stall, idleMs); }
      if (buf) yield decoder.decode(buf, { stream: true });
    }
    yield decoder.decode(); // flush any split multibyte tail
  } finally {
    stop();
  }
}

/**
 * Yield `data:` payload strings from an SSE body. Comment lines (`:`),
 * `event:` and `id:` fields are ignored; the stream ends at `data: [DONE]`.
 * Handles \r\n and split lines across chunk boundaries.
 */
export async function* sseData(res, opts = {}) {
  const { aborter = null, firstPayloadMs = 0 } = opts;
  let line = '';
  // First-payload watchdog (v0.69.2): a relay can hold the stream open and
  // dribble SSE comment lines (`:` keepalives) forever — bytes that keep
  // resetting the byte-idle watchdog in bodyChunks while carrying zero
  // content. If no real `data:` payload arrives within firstPayloadMs, abort
  // the request so the gateway surfaces a NETWORK error and the router
  // fails over to the next gateway instead of hanging the turn.
  let fpTimer = null;
  if (aborter && firstPayloadMs > 0) {
    fpTimer = setTimeout(() => {
      try { aborter.abort(new Error(`no stream payload within ${firstPayloadMs}ms`)); } catch { /* already aborted */ }
    }, firstPayloadMs);
  }
  try {
    for await (const chunk of bodyChunks(res, opts)) {
      let i = 0;
      while (i < chunk.length) {
        const nl = chunk.indexOf('\n', i);
        if (nl === -1) {
          line += chunk.slice(i);
          break;
        }
        line += chunk.slice(i, nl);
        i = nl + 1;
        const trimmed = line.replace(/\r$/, '');
        line = '';
        if (!trimmed || trimmed.startsWith(':')) continue; // comment / keepalive
        if (!trimmed.startsWith('data:')) continue; // event:/id:/unknown fields
        const payload = trimmed.slice(5).trim();
        if (payload === '[DONE]') return;
        if (payload) {
          if (fpTimer) { clearTimeout(fpTimer); fpTimer = null; }
          yield payload;
        }
      }
    }
  } finally {
    if (fpTimer) clearTimeout(fpTimer);
  }
}

/** Extract the content delta from one OpenAI-style SSE payload (or null). */
function openAiDeltaOf(payload) {
  try {
    const j = JSON.parse(payload);
    const d = j?.choices?.[0]?.delta;
    let text = null;
    if (typeof d?.content === 'string') text = d.content;
    else if (Array.isArray(d?.content)) text = d.content.map((p) => p?.text || '').join('');
    // Reasoning deltas (v0.64.0 live-wire lesson): reasoning models stream
    // their thinking as `delta.reasoning_content` (DeepSeek shape) or
    // `delta.reasoning` (OpenRouter shape) — INVISIBLE to every content
    // reader. A model can burn the ENTIRE output budget on these tokens and
    // end with finish_reason 'length' and ZERO content (2026-10-31 probe:
    // nemotron-3.5-super-vl:free, 5063 reasoning chars, empty content, 135s
    // of silence). Count them so the gateway can tell 'no content' from
    // 'content eaten by reasoning' honestly.
    let reasoning = null;
    if (typeof d?.reasoning_content === 'string') reasoning = d.reasoning_content;
    else if (typeof d?.reasoning === 'string') reasoning = d.reasoning;
    // Native tool calls arrive as fragments across chunks: index identifies
    // the call, while name/arguments are concatenated by the stream reader.
    const toolCalls = Array.isArray(d?.tool_calls) ? d.tool_calls : null;
    // finish_reason rides the last content chunk (v0.63.0): 'length' means the
    // relay cut the reply on the output budget — the wire's own truncation
    // witness, surfaced so the chat loop can diagnose instead of mislabeling
    // a cut-off reply as a formatting sneeze.
    return { text, reasoning, toolCalls, usage: j?.usage ?? null, finish: j?.choices?.[0]?.finish_reason ?? null };
  } catch {
    return { text: null, reasoning: null, toolCalls: null, usage: null, finish: null };
  }
}

/**
 * Consume an OpenAI-style SSE stream, calling onDelta(fragment) per content
 * chunk. Returns { text, usage, chunks, ttms } — ttms = ms to first delta.
 * Usage comes from the trailing usage-only chunk (include_usage) when the
 * gateway honors it.
 */
export async function streamOpenAI(res, onDelta, opts = {}) {
  const t0 = Date.now();
  let text = '';
  let reasoningChars = 0;
  let usage = null;
  let chunks = 0;
  let ttms = null;
  let finish = null;
  const calls = new Map();
  for await (const payload of sseData(res, opts)) {
    const { text: delta, reasoning, toolCalls, usage: u, finish: f } = openAiDeltaOf(payload);
    if (u) usage = extractUsage({ usage: u }); // normalized here — callers pass it straight through
    if (f) finish = f; // last chunk wins
    if (typeof reasoning === 'string' && reasoning) reasoningChars += reasoning.length;
    for (const [i, tc] of (toolCalls || []).entries()) {
      const index = Number.isInteger(tc?.index) ? tc.index : i;
      const cur = calls.get(index) || { id: '', type: 'function', function: { name: '', arguments: '' } };
      if (tc?.id) cur.id = tc.id;
      if (tc?.type) cur.type = tc.type;
      if (tc?.function?.name) cur.function.name += tc.function.name;
      if (tc?.function?.arguments) cur.function.arguments += tc.function.arguments;
      calls.set(index, cur);
    }
    if (typeof delta === 'string' && delta) {
      if (ttms === null) ttms = Date.now() - t0;
      chunks++;
      text += delta;
      try {
        onDelta?.(delta);
      } catch { /* a slow painter must never kill the stream */ }
    }
  }
  const toolCalls = [...calls.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, c]) => c)
    .filter((c) => c.function.name || c.function.arguments);
  return { text, usage, chunks, ttms, finish, reasoningChars, toolCalls };
}

/** Extract the content delta from one Ollama NDJSON line (or null). */
function ollamaDeltaOf(payload) {
  try {
    const j = JSON.parse(payload);
    const text = typeof j?.message?.content === 'string' ? j.message.content : null;
    return { text, done: Boolean(j?.done), final: j?.done ? j : null };
  } catch {
    return { text: null, done: false, final: null };
  }
}

/**
 * Consume an Ollama NDJSON chat stream. Returns { text, usage, chunks, ttms }
 * — usage mapped from the final done:true line's counters into the OpenAI-ish
 * shape extractUsage already understands.
 */
export async function streamNDJSON(res, onDelta, opts = {}) {
  const t0 = Date.now();
  let text = '';
  let chunks = 0;
  let ttms = null;
  let final = null;
  for await (const payload of bodyChunks(res, opts)) {
    for (const line of payload.split('\n')) {
      const t = line.trim();
      if (!t) continue;
      const { text: delta, done, final: f } = ollamaDeltaOf(t);
      if (f) final = f;
      if (typeof delta === 'string' && delta) {
        if (ttms === null) ttms = Date.now() - t0;
        chunks++;
        text += delta;
        try {
          onDelta?.(delta);
        } catch { /* painter must not kill the stream */ }
      }
      if (done) return { text, usage: mapOllamaUsage(final), chunks, ttms };
    }
  }
  return { text, usage: mapOllamaUsage(final), chunks, ttms };
}

function mapOllamaUsage(final) {
  if (!final) return null;
  const prompt = Number(final.prompt_eval_count) || 0;
  const completion = Number(final.eval_count) || 0;
  // Already in the normalized shape extractUsage produces elsewhere —
  // callers pass it straight through (usage.js cannot see these keys via
  // its usage-wrapper path without this mapping).
  return { promptTokens: prompt, completionTokens: completion, totalTokens: prompt + completion };
}

/**
 * Cap a buffered body read (v0.69.2): the header-phase timeout only bounds
 * time-to-headers — a relay that answers headers then never completes the
 * body hung `res.json()` forever. Race the read against an abort deadline;
 * the gateway's caller sees the rejection and fails over.
 */
export async function readBodyCapped(res, aborter, ms, asText = false) {
  const read = asText ? res.text() : res.json();
  if (!aborter || !ms) return read;
  let t = null;
  try {
    return await Promise.race([
      read,
      new Promise((_, rej) => {
        t = setTimeout(() => {
          try { aborter.abort(new Error(`buffered body exceeded ${ms}ms`)); } catch { /* already aborted */ }
          rej(new Error(`buffered body exceeded ${ms}ms`));
        }, ms);
      }),
    ]);
  } finally {
    if (t) clearTimeout(t);
  }
}

/**
 * One entry point for OpenAI-style relays: consume `res` as SSE when the
 * gateway actually streamed, else fall back to the classic buffered JSON
 * body (relays that ignore stream:true must keep working untouched).
 * Returns { text, usage, streamed, ttms }.
 */
export async function openAIStreamOrBuffer(res, onDelta, opts = {}) {
  const ctype = String(res.headers?.get?.('content-type') || '');
  if (/text\/event-stream/i.test(ctype)) {
    const { text, usage, ttms, finish, reasoningChars, toolCalls } = await streamOpenAI(res, onDelta, opts);
    return { text, usage, streamed: true, ttms, truncated: finish === 'length', reasoningChars, toolCalls, finish };
  }
  const json = await readBodyCapped(res, opts.aborter, opts.firstPayloadMs ?? 60000).catch(() => null);
  const msg = json?.choices?.[0]?.message;
  const text =
    typeof msg?.content === 'string'
      ? msg.content
      : Array.isArray(msg?.content)
        ? msg.content.map((p) => p?.text || '').join('')
        : null;
  // Buffered reasoning (v0.64.0): same witness as the SSE path — a reasoning
  // model's thinking lands on message.reasoning / message.reasoning_content.
  const reasoning = typeof msg?.reasoning === 'string' ? msg.reasoning : typeof msg?.reasoning_content === 'string' ? msg.reasoning_content : '';
  const toolCalls = Array.isArray(msg?.tool_calls) ? msg.tool_calls : null;
  // finish_reason 'length' = the relay cut the reply on max_tokens (v0.63.0).
  return { text, usage: json?.usage ?? null, streamed: false, ttms: null, truncated: json?.choices?.[0]?.finish_reason === 'length', reasoningChars: reasoning.length, toolCalls, finish: json?.choices?.[0]?.finish_reason ?? null };
}
