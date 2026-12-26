// sources.js — the public catalogues the discovery job reads.
//
// These are documentation/data sources, not inference providers. The job only
// GETs text/JSON/YAML from them; it never clones or executes their code. Every
// result stays UNVERIFIED until an endpoint probe succeeds.

import { safeHttps } from './parsers.js';

export const DISCOVERY_SOURCES = [
  {
    id: 'freeai-today',
    name: 'FreeAI.today',
    kind: 'freeai',
    homepage: 'https://freeai.today',
    repo: '320exh/freeai.today',
    modelsUrl: 'https://freeai.today/api/models/free',
    providersUrl: 'https://freeai.today/api/providers',
  },
  {
    id: 'awesome-free-ai',
    name: 'awesome-free-ai',
    kind: 'awesome-free-ai',
    homepage: 'https://github.com/KhairallahA/awesome-free-ai',
    repo: 'KhairallahA/awesome-free-ai',
    providersUrl: 'https://raw.githubusercontent.com/KhairallahA/awesome-free-ai/main/data/providers.json',
    modelsUrl: 'https://raw.githubusercontent.com/KhairallahA/awesome-free-ai/main/data/models.json',
  },
  {
    id: 'free-llm-api-hub',
    name: 'free-llm-api-hub',
    kind: 'hub',
    homepage: 'https://github.com/SidSharma010/free-llm-api-hub',
    repo: 'SidSharma010/free-llm-api-hub',
    providersUrl: 'https://raw.githubusercontent.com/SidSharma010/free-llm-api-hub/main/providers.json',
  },
  {
    id: 'free-llm-api-deals',
    name: 'free-llm-api-deals',
    kind: 'deals',
    homepage: 'https://github.com/RomeroYang/free-llm-api-deals',
    repo: 'RomeroYang/free-llm-api-deals',
    dealsUrl: 'https://raw.githubusercontent.com/RomeroYang/free-llm-api-deals/main/deals.json',
  },
  {
    id: 'free-llm-gateway',
    name: 'MrFadiAi free-llm-gateway',
    kind: 'gateway-yaml',
    homepage: 'https://github.com/MrFadiAi/free-llm-gateway',
    repo: 'MrFadiAi/free-llm-gateway',
    modelsUrl: 'https://raw.githubusercontent.com/MrFadiAi/free-llm-gateway/master/models.yaml',
  },
  {
    id: 'awesome-free-llm-apis',
    name: 'awesome-free-llm-apis (amardeeplakshkar)',
    kind: 'markdown',
    homepage: 'https://github.com/amardeeplakshkar/awesome-free-llm-apis',
    repo: 'amardeeplakshkar/awesome-free-llm-apis',
    readmeUrls: ['https://raw.githubusercontent.com/amardeeplakshkar/awesome-free-llm-apis/main/README.md'],
  },
  {
    id: 'awesome-free-llm-apis-heydryft',
    name: 'awesome-free-llm-apis (heydryft)',
    kind: 'markdown',
    homepage: 'https://github.com/heydryft/awesome-free-llm-apis-1',
    repo: 'heydryft/awesome-free-llm-apis-1',
    readmeUrls: ['https://raw.githubusercontent.com/heydryft/awesome-free-llm-apis-1/main/README.md'],
  },
  {
    id: 'awesome-free-llm-apis-devanasolver',
    name: 'awesome-free-llm-apis (devanasolver)',
    kind: 'markdown',
    homepage: 'https://github.com/devanasolver/awesome-free-llm-apis',
    repo: 'devanasolver/awesome-free-llm-apis',
    readmeUrls: ['https://raw.githubusercontent.com/devanasolver/awesome-free-llm-apis/main/README.md'],
  },
  {
    id: 'free-llm-apis',
    name: 'free-llm-apis (mrlupien-ai)',
    kind: 'markdown',
    homepage: 'https://github.com/mrlupien-ai/free-llm-apis',
    repo: 'mrlupien-ai/free-llm-apis',
    readmeUrls: ['https://raw.githubusercontent.com/mrlupien-ai/free-llm-apis/main/README.md'],
  },
  {
    id: 'free-llm-api-provider',
    name: 'FREE-LLM-API-Provider (CYBIRD-D)',
    kind: 'markdown',
    homepage: 'https://github.com/CYBIRD-D/FREE-LLM-API-Provider',
    repo: 'CYBIRD-D/FREE-LLM-API-Provider',
    readmeUrls: [
      'https://raw.githubusercontent.com/CYBIRD-D/FREE-LLM-API-Provider/main/readme.md',
      'https://raw.githubusercontent.com/CYBIRD-D/FREE-LLM-API-Provider/main/README.md',
    ],
  },
  {
    id: 'free-llm-roster',
    name: 'free-llm-roster (cabanj)',
    kind: 'markdown',
    homepage: 'https://github.com/cabanj/free-llm-roster',
    repo: 'cabanj/free-llm-roster',
    readmeUrls: ['https://raw.githubusercontent.com/cabanj/free-llm-roster/main/README.md'],
  },
  {
    id: 'free-llm-list',
    name: 'free-llm-list (aditya1271)',
    kind: 'markdown',
    homepage: 'https://github.com/aditya1271/free-llm-list',
    repo: 'aditya1271/free-llm-list',
    readmeUrls: ['https://raw.githubusercontent.com/aditya1271/free-llm-list/main/README.md'],
  },
];

const MAX_BYTES = 2_000_000;

export async function discoveryFetch(url, { fetchImpl = globalThis.fetch, timeoutMs = 20000, maxBytes = MAX_BYTES } = {}) {
  const safe = safeHttps(url);
  if (!safe) return { ok: false, url, error: 'refused non-https or private URL' };
  if (typeof fetchImpl !== 'function') return { ok: false, url: safe, error: 'fetch unavailable' };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error(`timeout ${timeoutMs}ms`)), timeoutMs);
  try {
    const res = await fetchImpl(safe, {
      method: 'GET',
      redirect: 'follow',
      signal: ctrl.signal,
      headers: { 'user-agent': 'engineer-buddy-discovery/1.0 (+https://github.com/lewiseinstein15-Tech/engineer-buddy)', accept: 'application/json, text/plain, text/markdown, application/yaml, */*' },
    });
    // A redirect is followed by fetch; re-check the final URL so a public
    // catalogue cannot bounce us to http:// or a private address.
    if (res.url && !safeHttps(res.url)) {
      return { ok: false, url: safe, status: res.status, error: 'redirected to a non-https/private URL' };
    }
    const len = Number(res.headers?.get?.('content-length')) || 0;
    if (len > maxBytes) return { ok: false, url: safe, status: res.status, error: `body too large (${len} bytes)` };
    const text = await res.text();
    if (text.length > maxBytes) return { ok: false, url: safe, status: res.status, error: `body too large (${text.length} chars)` };
    return { ok: res.ok, url: safe, status: res.status, text, contentType: res.headers?.get?.('content-type') || '' };
  } catch (e) {
    return { ok: false, url: safe, error: e?.message || String(e) };
  } finally {
    clearTimeout(timer);
  }
}

export async function discoveryJson(url, opts = {}) {
  const r = await discoveryFetch(url, opts);
  if (!r.ok) return { ...r, json: null };
  try {
    return { ...r, json: JSON.parse(r.text) };
  } catch (e) {
    return { ...r, ok: false, json: null, error: `invalid JSON: ${e.message}` };
  }
}
