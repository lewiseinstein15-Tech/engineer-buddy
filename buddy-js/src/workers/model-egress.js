// Restricted OpenAI-compatible egress for a future network-isolated worker.
// Not currently wired to the supervisor. Model traffic still leaves the host.
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';

const MAX_REQUEST = 2 * 1024 * 1024, MAX_RESPONSE = 10 * 1024 * 1024;
export async function createModelEgress({ socketPath, baseUrl, apiKey, model, maxRequests = 40, request = https.request }) {
  const base = new URL(baseUrl);
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash || !base.hostname) throw new Error('model egress requires a fixed HTTPS base URL without credentials or query');
  if (typeof apiKey !== 'string' || !apiKey.trim() || /[\r\n]/.test(apiKey)) throw new Error('model egress requires an API key');
  if (typeof model !== 'string' || !model || model.length > 200 || /[\x00-\x1f]/.test(model)) throw new Error('model egress requires a model');
  if (!Number.isInteger(maxRequests) || maxRequests < 1 || maxRequests > 100) throw new Error('invalid egress request budget');
  const endpoint = new URL(base.href.replace(/\/+$/, '') + '/chat/completions');
  let count = 0, active = 0, closed = false; const upstreams = new Set(), sockets = new Set();
  const server = http.createServer((req, res) => {
    const fail = (status, text) => { if (!res.headersSent) res.writeHead(status, { 'content-type': 'text/plain', 'connection': 'close' }); if (!res.destroyed) res.end(text); };
    if (closed || req.method !== 'POST' || req.url !== '/v1/chat/completions') { req.resume(); return fail(403, 'request not permitted'); }
    if (count >= maxRequests || active >= 2) { req.resume(); return fail(429, 'model request budget exhausted'); }
    count++; active++; let chunks = [], size = 0, done = false;
    const release = () => { if (!done) { done = true; active--; } };
    req.on('error', () => { release(); res.destroy(); });
    res.on('close', release);
    req.on('data', chunk => { size += chunk.length; if (size > MAX_REQUEST) { chunks = []; fail(413, 'request too large'); req.destroy(); release(); } else chunks.push(chunk); });
    req.on('end', () => {
      if (size > MAX_REQUEST || done || closed) return;
      let payload; try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { release(); return fail(400, 'invalid JSON'); }
      if (!payload || Array.isArray(payload) || typeof payload !== 'object' || payload.model !== model || !Array.isArray(payload.messages)) { release(); return fail(403, 'model or payload not permitted'); }
      for (const k of ['max_tokens', 'max_completion_tokens']) if (payload[k] !== undefined && (!Number.isInteger(payload[k]) || payload[k] < 1 || payload[k] > 2048)) { release(); return fail(400, 'invalid token limit'); }
      if (payload.max_tokens === undefined && payload.max_completion_tokens === undefined) payload.max_tokens = 2048;
      const body = Buffer.from(JSON.stringify(payload));
      let up;
      try {
        up = request(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': body.length, authorization: `Bearer ${apiKey}` }, timeout: 60000 }, upstream => {
          if (upstream.statusCode >= 300 && upstream.statusCode < 400) { upstream.resume(); release(); return fail(502, 'upstream redirect refused'); }
          res.writeHead(upstream.statusCode || 502, { 'content-type': String(upstream.headers['content-type'] || 'application/json').slice(0, 150), 'cache-control': 'no-store' });
          let bytes = 0;
          upstream.on('data', c => { bytes += c.length; if (bytes > MAX_RESPONSE) { upstream.destroy(); res.destroy(); release(); } else if (!res.write(c)) upstream.pause(); });
          res.on('drain', () => upstream.resume());
          upstream.on('end', () => { release(); res.end(); });
          upstream.on('error', () => { release(); res.destroy(); });
        });
        upstreams.add(up); up.on('close', () => upstreams.delete(up));
        up.on('timeout', () => up.destroy()); up.on('error', () => { release(); fail(502, 'model provider request failed'); });
        res.on('close', () => { if (!res.writableEnded) up.destroy(); });
        up.end(body);
      } catch { release(); fail(502, 'model provider request failed'); }
    });
  });
  server.headersTimeout = 10000; server.requestTimeout = 30000; server.keepAliveTimeout = 1000;
  server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  // Caller provides a private, short-lived directory; never unlink arbitrary paths.
  const dir = fs.statSync(path.dirname(socketPath));
  if (!dir.isDirectory() || (dir.mode & 0o077) !== 0 || dir.uid !== process.getuid?.()) throw new Error('model egress requires a private socket directory');
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socketPath, () => { server.removeListener('error', reject); resolve(); }); });
  try { fs.chmodSync(socketPath, 0o600); } catch (e) { server.close(); throw e; }
  return { socketPath, get requestCount() { return count; }, async close() { if (closed) return; closed = true; for (const up of upstreams) up.destroy(); for (const s of sockets) s.destroy(); await new Promise(resolve => server.close(resolve)); try { fs.unlinkSync(socketPath); } catch {} } };
}
