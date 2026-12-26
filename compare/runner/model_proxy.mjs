// model_proxy.mjs — an HTTP→HTTPS bridge for the live comparison.
//
// The Rattle port has no TLS: its HTTP client speaks plain sockets, so it can
// reach an `http://` gateway but not an `https://` one. The live benchmark puts
// both implementations behind this proxy so that (a) the port can talk to the
// same remote model and (b) both sides take the same network path, which is
// what makes their wall-clock numbers comparable.
//
// The proxy is transport only. It does not rewrite prompts, retry, or answer
// anything itself: whatever the upstream model says is what the client gets.
import http from 'node:http';
import https from 'node:https';

const DEFAULT_UPSTREAM = 'https://blockrun.ai/api/v1';

/**
 * Start the bridge.
 *
 * @param {object} options
 * @param {string} [options.upstream] upstream OpenAI-compatible base URL
 * @param {number} [options.minSpacingMs] minimum gap between upstream calls;
 *   the free tier allows 10 requests/minute, so a queue is cheaper than 429s.
 * @returns {Promise<{url: string, calls: object[], close: () => Promise<void>}>}
 */
export async function startModelProxy({ upstream = DEFAULT_UPSTREAM, minSpacingMs = 6500 } = {}) {
  const calls = [];
  let lastStart = 0;
  let queue = Promise.resolve();

  const forward = (body, headers) =>
    new Promise((resolve, reject) => {
      const target = new URL(`${upstream.replace(/\/$/, '')}/chat/completions`);
      const request = https.request(
        {
          hostname: target.hostname,
          path: `${target.pathname}${target.search}`,
          method: 'POST',
          headers: { ...headers, host: target.hostname },
        },
        (response) => {
          let text = '';
          response.on('data', (chunk) => {
            text += chunk;
          });
          response.on('end', () => resolve({ status: response.statusCode, text }));
        },
      );
      request.on('error', reject);
      request.setTimeout(120000, () => request.destroy(new Error('upstream timeout')));
      request.end(body);
    });

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      const headers = { 'Content-Type': 'application/json' };
      if (req.headers.authorization) headers.authorization = req.headers.authorization;
      queue = queue.then(async () => {
        const wait = Math.max(0, minSpacingMs - (Date.now() - lastStart));
        if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
        lastStart = Date.now();
        const started = Date.now();
        try {
          const upstreamResponse = await forward(raw, headers);
          const elapsed = Date.now() - started;
          let usage = {};
          let reply = '';
          try {
            const parsed = JSON.parse(upstreamResponse.text);
            usage = parsed.usage || {};
            reply = parsed.choices?.[0]?.message?.content ?? '';
          } catch {
            /* recorded as an empty reply below */
          }
          calls.push({
            status: upstreamResponse.status,
            promptBytes: raw.length,
            promptTokens: usage.prompt_tokens ?? 0,
            completionTokens: usage.completion_tokens ?? 0,
            elapsedMs: elapsed,
            replyChars: reply.length,
            error: upstreamResponse.status >= 300 ? upstreamResponse.text.slice(0, 200) : null,
          });
          res.writeHead(upstreamResponse.status, { 'Content-Type': 'application/json' });
          res.end(upstreamResponse.text);
        } catch (error) {
          calls.push({ status: 0, promptBytes: raw.length, error: String(error.message || error) });
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: `proxy: ${error.message || error}` } }));
        }
      });
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    port,
    url: `http://127.0.0.1:${port}/v1`,
    calls,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
