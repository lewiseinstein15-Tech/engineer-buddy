// fake_model.mjs — a scripted model server, so the whole loop can be tested
// without a model, a key or a network.
//
// It speaks the two dialects the implementations use: OpenAI chat-completions
// (`/v1/chat/completions`, which the Rattle gateway speaks) and Ollama-native
// (`/api/chat`, which the original's ollama gateway speaks). Both get the same
// reply for the same conversation, and both requests are logged, so the test
// can compare prompt size, call count and wall time between the two.
import http from 'node:http';

/** Rough token estimate: the same 4-chars-per-token rule both sides use. */
export function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text).length / 4));
}

/**
 * Decide the next reply from the conversation so far.
 *
 * Reactive rather than scripted by index: the two implementations may take a
 * different number of turns (planning phases, retries), and a fixed script
 * would break the moment they diverge. Each reply depends only on what the
 * model has already been told, which is what a real model would see.
 */
export function defaultPolicy(messages) {
  // Content may be a string or a list of parts, depending on the dialect and
  // the implementation; flatten both so one policy reads both.
  const flatten = (content) => (typeof content === 'string' ? content : JSON.stringify(content ?? ''));
  const assistant = messages.filter((m) => m.role === 'assistant').map((m) => flatten(m.content)).join('\n');
  const observed = messages.filter((m) => m.role === 'user').map((m) => flatten(m.content)).join('\n');
  // The tool menu lives in the system message, so only assistant turns count
  // as "already tried" — otherwise the menu itself looks like a tool call.
  const alreadyEdited = /"tool"\s*:\s*"fs_(edit|replace)"/.test(assistant);
  if (/OK replaced|replaced snippet/.test(observed)) return { tool: 'finish', result: { message: 'fixed add()' } };
  if (alreadyEdited) return { tool: 'finish', result: { message: 'edit already attempted' } };
  if (/export function add/.test(observed)) {
    return { tool: 'fs_edit', args: { path: 'app.js', find: 'return a - b;', replace: 'return a + b;' } };
  }
  return { tool: 'fs_read', args: { path: 'app.js' } };
}

function openAiBody(content, promptTokens) {
  return {
    id: 'chatcmpl-fake',
    object: 'chat.completion',
    model: 'fake-model',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: promptTokens, completion_tokens: estimateTokens(content), total_tokens: promptTokens + estimateTokens(content) },
  };
}

function ollamaBody(content, promptTokens) {
  return {
    model: 'fake-model',
    created_at: new Date().toISOString(),
    message: { role: 'assistant', content },
    done: true,
    done_reason: 'stop',
    prompt_eval_count: promptTokens,
    eval_count: estimateTokens(content),
  };
}

/**
 * Start the server. Returns `{ url, calls, close }`, where `calls` is one entry
 * per model request: `{ dialect, promptBytes, promptTokens, reply }`.
 */
export async function startFakeModel({ policy = defaultPolicy, captureRaw = false, delayMs = 0 } = {}) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', async () => {
      let payload = {};
      try {
        payload = JSON.parse(raw || '{}');
      } catch {
        payload = {};
      }
      const messages = Array.isArray(payload.messages) ? payload.messages : [];
      const decision = policy(messages, payload);
      const content = typeof decision === 'string' ? decision : JSON.stringify(decision);
      const promptTokens = estimateTokens(messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''))).join('\n'));
      const dialect = req.url.includes('/api/chat') ? 'ollama' : 'openai';
      calls.push({ dialect, path: req.url, promptBytes: raw.length, promptTokens, reply: content, ...(captureRaw ? { raw } : {}) });
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      const body = dialect === 'ollama' ? ollamaBody(content, promptTokens) : openAiBody(content, promptTokens);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    calls,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
