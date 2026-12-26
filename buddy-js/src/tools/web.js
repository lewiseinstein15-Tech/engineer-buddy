// web.js — Buddy's keyless window to the internet: web_fetch + web_search.
//
// Zero dependencies: Node >= 20 ships `fetch` (undici) built in.
// Search is keyless: DuckDuckGo's HTML endpoints (html. → lite. fallback),
// parsed with regex — no API key, no SDK, no npm packages.
//
// Safety model (matches the harness guardrail discipline):
//   scheme allowlist   — only http(s); file://, ftp://, data: rejected
//   SSRF guard         — localhost / private / link-local / metadata IPs blocked
//   read-only          — neither tool mutates anything, so no approval gate
//   capped + timed     — every fetch has a hard timeout and a char cap
//
// `fetchImpl` is injectable so tests run fully offline.

const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '©',
  reg: '®', trade: '™', mdash: '—', ndash: '–', hellip: '…', rsquo: '’',
  lsquo: '‘', rdquo: '”', ldquo: '“', middot: '·', laquo: '«', raquo: '»',
  deg: '°', plusmn: '±', times: '×', divide: '÷', euro: '€', pound: '£',
};

/** Decode HTML entities (named + numeric). Exported for tests. */
export function decodeEntities(s) {
  return String(s ?? '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    })
    .replace(/&([a-z]+);/gi, (m, name) => NAMED_ENTITIES[name.toLowerCase()] ?? m);
}

/** Convert HTML to readable plain text (regex-based, no DOM). Exported for tests. */
export function htmlToText(html) {
  let s = String(html ?? '');
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  s = s.replace(/<(script|style|noscript|svg|head|nav|footer)\b[\s\S]*?<\/\1>/gi, ' ');
  // Block-level boundaries become newlines.
  s = s.replace(/<\/(?:p|div|section|article|header|main|li|tr|h[1-6]|blockquote|pre|table|ul|ol|dl)>/gi, '\n');
  s = s.replace(/<(?:br|hr)\s*\/?>/gi, '\n');
  s = s.replace(/<\/(?:td|th)>/gi, ' ');
  // Strip every remaining tag.
  s = s.replace(/<[^>]+>/g, ' ');
  s = decodeEntities(s).replace(/\u00a0/g, ' ');
  // Tidy whitespace: never touch content inside code-ish blank lines.
  s = s
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return s;
}

/** True when a hostname must not be fetched (SSRF guard). Exported for tests.
 *  v0.42.0 fix (red team): WHATWG URL keeps BRACKETS in hostname for IPv6
 *  ("[fd00::1]") — strip them first or every private/link-local v6 range
 *  (fc00::/7, fe80::/10) slips through the prefix regexes below. */
export function blockedHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[+/, '').replace(/\]+$/, '').replace(/\.$/, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h === '::1' || h === '[::1]' || h === '0.0.0.0') return true;
  const m = h.match(/^(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (m) {
    const [a, b] = m[1].split('.').map(Number);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true; // cloud metadata endpoints
  }
  if (/^(fc|fd)[0-9a-f]{2}:/i.test(h) || /^fe80:/i.test(h)) return true; // IPv6 private/link-local
  return false;
}

function stripTags(s) {
  return decodeEntities(String(s ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

/** Unwrap DuckDuckGo redirect links (//duckduckgo.com/l/?uddg=<enc>) to real URLs. */
function unwrapDdg(href) {
  let h = String(href || '').trim();
  if (!h) return '';
  const m = h.match(/[?&]uddg=([^&]+)/);
  if (m) {
    try {
      h = decodeURIComponent(m[1]);
    } catch {
      return '';
    }
  } else if (h.startsWith('//')) {
    h = `https:${h}`;
  }
  if (!/^https?:\/\//i.test(h)) return '';
  try {
    const u = new URL(h);
    if (blockedHost(u.hostname)) return '';
    return u.href;
  } catch {
    return '';
  }
}

/** Parse DuckDuckGo results (html endpoint + lite endpoint shapes). Exported for tests. */
export function parseDdgResults(html, { limit = 5 } = {}) {
  const anchors = [];
  const anchorRes = [
    /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g,
    /<a[^>]*href="([^"]+)"[^>]*class='result-link'[^>]*>([\s\S]*?)<\/a>/g,
  ];
  for (const re of anchorRes) {
    let m;
    while ((m = re.exec(String(html ?? ''))) !== null) anchors.push({ href: m[1], title: m[2] });
    if (anchors.length) break;
  }
  const snippets = [];
  const snippetRes = [
    /<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g,
    /<td[^>]*class='result-snippet'[^>]*>([\s\S]*?)<\/td>/g,
  ];
  for (const re of snippetRes) {
    let m;
    while ((m = re.exec(String(html ?? ''))) !== null) snippets.push(stripTags(m[1]));
    if (snippets.length) break;
  }
  const seen = new Set();
  const out = [];
  for (let i = 0; i < anchors.length && out.length < limit; i++) {
    const url = unwrapDdg(anchors[i].href);
    const title = stripTags(anchors[i].title);
    if (!url || !title) continue;
    const key = url.replace(/\/$/, '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ url, title, snippet: snippets[i] || '' });
  }
  return out;
}

// ── Additional keyless providers ─────────────────────────────────────────────
// DuckDuckGo answers datacenter/VPN clients with a 202 challenge page and no
// results. Bing's RSS endpoint is keyless, stable and trivially parseable, so
// it is the primary; Bing HTML and DDG remain fallbacks.

/** Decode one XML/HTML text node, including a simple CDATA wrapper. */
function textNode(s) {
  return stripTags(String(s ?? '').replace(/^\s*<!\[CDATA\[|\]\]>\s*$/g, ''));
}

function safeHttpUrl(href) {
  const h = decodeEntities(String(href ?? '')).trim();
  if (!/^https?:\/\//i.test(h)) return '';
  try {
    const u = new URL(h);
    if (blockedHost(u.hostname)) return '';
    return u.href;
  } catch {
    return '';
  }
}

const TITLE_MAX = 160;
const SNIPPET_MAX = 300;

/** One verbose Bing snippet must not evict the other ranked results. */
function clipResult(r) {
  const clip = (s, n) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);
  return { ...r, title: clip(r.title, TITLE_MAX), snippet: clip(r.snippet || '', SNIPPET_MAX) };
}

function dedupeResults(results, limit) {
  const seen = new Set();
  const out = [];
  for (const r of results) {
    if (!r?.url || !r?.title) continue;
    const key = r.url.replace(/\/$/, '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clipResult(r));
    if (out.length >= limit) break;
  }
  return out;
}

/** Parse Bing's keyless RSS endpoint. Exported for tests. */
export function parseBingRss(xml, { limit = 5 } = {}) {
  const out = [];
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = itemRe.exec(String(xml ?? ''))) !== null) {
    const block = m[1];
    const title = textNode((/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(block) || [])[1]);
    const link = textNode((/<link\b[^>]*>([\s\S]*?)<\/link>/i.exec(block) || [])[1]);
    const snippet = textNode((/<description\b[^>]*>([\s\S]*?)<\/description>/i.exec(block) || [])[1]);
    const url = safeHttpUrl(link);
    if (!title || !url) continue;
    out.push({ url, title, snippet });
  }
  return dedupeResults(out, limit);
}

/** Unwrap Bing's /ck/a?u=a1<base64url> redirect links. */
function unwrapBingUrl(href) {
  let h = decodeEntities(String(href ?? '')).trim();
  const m = h.match(/[?&]u=a1([^&]+)/);
  if (m) {
    try {
      h = Buffer.from(decodeURIComponent(m[1]), 'base64url').toString('utf8');
    } catch {
      return '';
    }
  }
  const url = safeHttpUrl(h);
  if (!url) return '';
  try {
    const u = new URL(url);
    if (/(^|\.)bing\.com$/i.test(u.hostname) && /\/ck\/a\b/.test(u.pathname)) return '';
  } catch {
    return '';
  }
  return url;
}

/** Parse Bing's HTML results (b_algo blocks). Exported for tests. */
export function parseBingHtml(html, { limit = 5 } = {}) {
  const out = [];
  const blockRe = /<li[^>]*class="[^"]*\bb_algo\b[^"]*"[^>]*>([\s\S]*?)(?=<li[^>]*class="[^"]*\bb_algo\b|<\/ol>|$)/gi;
  let m;
  while ((m = blockRe.exec(String(html ?? ''))) !== null) {
    const block = m[1];
    const h2 = /<h2\b[^>]*>([\s\S]*?)<\/h2>/i.exec(block);
    if (!h2) continue;
    const a = /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(h2[1]);
    if (!a) continue;
    const url = unwrapBingUrl(a[1]);
    const title = textNode(a[2]);
    if (!url || !title) continue;
    const p = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(block);
    const snippet = p ? textNode(p[1]).replace(/\s*Read more\s*$/i, '') : '';
    out.push({ url, title, snippet });
  }
  return dedupeResults(out, limit);
}

/** Parse a SearXNG JSON response (self-hosted or a trusted instance). */
export function parseSearxJson(text, { limit = 5 } = {}) {
  let data;
  try {
    data = JSON.parse(String(text ?? ''));
  } catch {
    return [];
  }
  const arr = Array.isArray(data?.results) ? data.results : [];
  const out = [];
  for (const r of arr) {
    const url = safeHttpUrl(r?.url);
    const title = textNode(r?.title);
    if (!url || !title) continue;
    out.push({ url, title, snippet: textNode(r?.content) });
  }
  return dedupeResults(out, limit);
}

function looksBlocked(html) {
  const head = String(html ?? '').slice(0, 6000).toLowerCase();
  return /anomaly-modal|challenge-form|verify you are human|verifying your browser|access denied|captcha/.test(head);
}

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

/**
 * Build the keyless web tools.
 * @param {object} opts
 * @param {function} [opts.fetchImpl]   fetch-compatible fn (defaults to globalThis.fetch)
 * @param {number}   [opts.timeoutMs]   per-request timeout (default 25000)
 * @param {number}   [opts.maxChars]    default content cap for web_fetch (default 12000)
 * @returns tools with {name, description, args, run, render}
 */
export function buildWebTools({
  fetchImpl = globalThis.fetch,
  timeoutMs = 25000,
  maxChars = 12000,
  searxngUrl = process.env.BUDDY_SEARXNG_URL,
} = {}) {
  const HEADERS = {
    'user-agent': UA,
    accept: 'text/html,application/xhtml+xml,application/json;q=0.9,text/plain;q=0.8,*/*;q=0.5',
    'accept-language': 'en-US,en;q=0.9',
  };

  // Follow redirects ourselves so every hop passes the SSRF guard. Node's
  // `redirect: 'error'` made every canonicalising site (openai.com → chatgpt.com,
  // platform.openai.com → developers.openai.com) fail with "fetch failed".
  async function get(url, signal, ms = timeoutMs) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), ms);
    const onOuterAbort = () => ac.abort();
    if (signal) {
      if (signal.aborted) ac.abort();
      else signal.addEventListener('abort', onOuterAbort, { once: true });
    }
    try {
      let current = url;
      for (let hop = 0; hop <= 8; hop++) {
        const res = await fetchImpl(current, {
          redirect: 'manual',
          signal: ac.signal,
          headers: HEADERS,
        });
        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers?.get?.('location');
          if (!loc) return res;
          let next;
          try {
            next = new URL(loc, current);
          } catch {
            throw new Error(`invalid redirect from ${current}`);
          }
          if (!/^https?:$/.test(next.protocol)) throw new Error(`redirect to non-http(s): ${next.href}`);
          if (blockedHost(next.hostname)) throw new Error(`redirect to blocked address: ${next.hostname}`);
          current = next.href;
          continue;
        }
        try {
          Object.defineProperty(res, 'finalUrl', { value: current, configurable: true });
        } catch {
          /* response object is not extensible — web_fetch falls back to res.url */
        }
        return res;
      }
      throw new Error(`too many redirects (>8) starting at ${url}`);
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onOuterAbort);
    }
  }

  const providers = [];
  if (searxngUrl) {
    const base = String(searxngUrl).replace(/\/+$/, '');
    providers.push({
      id: 'searxng',
      label: 'SearXNG',
      url: (q) => `${base}/search?q=${encodeURIComponent(q)}&format=json`,
      parse: parseSearxJson,
    });
  }
  providers.push(
    {
      id: 'bing-rss',
      label: 'Bing RSS',
      url: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}&format=rss`,
      parse: parseBingRss,
    },
    {
      id: 'ddg-html',
      label: 'DuckDuckGo HTML',
      url: (q) => `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`,
      parse: parseDdgResults,
    },
    {
      id: 'ddg-lite',
      label: 'DuckDuckGo Lite',
      url: (q) => `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(q)}`,
      parse: parseDdgResults,
    },
    {
      id: 'bing-html',
      label: 'Bing',
      url: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
      parse: parseBingHtml,
    },
  );

  const cache = new Map();
  const CACHE_TTL_MS = 5 * 60 * 1000;
  const CACHE_MAX = 50;

  return [
    {
      name: 'web_search',
      description:
        'Search the web (keyless, no API needed). Returns ranked title + URL + snippet results. Use short keyword queries (not full URLs); use web_fetch for a URL you already know. Use it first to find the right documentation/blog URL, then read pages with web_fetch.',
      args: '{"query":"nodejs fs promises api docs","n":5}',
      render: (a) => `web_search ${JSON.stringify(a?.query ?? '')}`,
      run: async ({ query, n } = {}) => {
        const q = String(query || '').trim();
        if (!q) return 'ERROR: query required';
        if (q.length > 300) return 'ERROR: query too long (max 300 chars)';
        const want = clamp(Number(n) || 5, 1, 10);
        const key = `${q.toLowerCase().replace(/\s+/g, ' ')}|${want}`;
        const hit = cache.get(key);
        if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.text;

        const attempts = [];
        const deadline = new AbortController();
        const deadlineTimer = setTimeout(() => deadline.abort(), 20000);
        try {
          for (const provider of providers) {
            if (deadline.signal.aborted) break;
            let res;
            try {
              res = await get(provider.url(q), deadline.signal, Math.min(timeoutMs, 10000));
            } catch (e) {
              attempts.push(`${provider.id}: ${e?.message || e}`);
              continue;
            }
            const status = Number(res.status) || 0;
            if (status !== 200) {
              // DDG's 202 "anomaly" page is a challenge, not results.
              attempts.push(`${provider.id}: HTTP ${status || '?'}`);
              continue;
            }
            let body = '';
            try {
              body = String(await res.text()).slice(0, 500000);
            } catch (e) {
              attempts.push(`${provider.id}: ${e?.message || e}`);
              continue;
            }
            const results = provider.parse(body, { limit: want });
            if (!results.length) {
              attempts.push(`${provider.id}: no results${looksBlocked(body) ? ' (challenge page)' : ''}`);
              continue;
            }
            const text = `SEARCH "${q}" — top ${results.length} results (${provider.label}):\n${results
              .map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}${r.snippet ? `\n   ${r.snippet}` : ''}`)
              .join('\n')}`;
            if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
            cache.set(key, { at: Date.now(), text });
            return text;
          }
        } finally {
          clearTimeout(deadlineTimer);
        }
        const timedOut = deadline.signal.aborted;
        return `ERROR: no results for "${q}" — ${timedOut ? 'search deadline (20s) hit; ' : ''}providers: ${attempts.join(' · ')}. Try web_fetch on a known URL, or set BUDDY_SEARXNG_URL to your own SearXNG instance.`;
      },
    },
    {
      name: 'web_fetch',
      description:
        'Read a web page (docs, blog posts, raw text/JSON). Read-only. HTML is converted to plain text; content is capped — raise max_chars (up to 50000) if the page was truncated.',
      args: '{"url":"https://nodejs.org/api/fs.html","max_chars":12000}',
      render: (a) => `web_fetch ${a?.url || ''}`,
      run: async ({ url, max_chars } = {}, ctx = {}) => {
        const u = String(url || '').trim();
        let parsed;
        try {
          parsed = new URL(u);
        } catch {
          return 'ERROR: url must be a valid absolute http(s) URL';
        }
        if (!/^https?:$/.test(parsed.protocol)) return 'ERROR: only http(s) URLs are allowed';
        if (blockedHost(parsed.hostname)) return 'ERROR: requests to local/internal addresses are blocked';
        const cap = clamp(Math.round(Number(max_chars) || maxChars), 500, 50000);
        try {
          const res = await get(parsed.href, ctx.signal);
          const status = res.status;
          const finalUrl = String(res.finalUrl || res.url || parsed.href);
          if (status < 200 || status >= 300) return `ERROR: HTTP ${status} for ${finalUrl}`;
          const ctype = String(res.headers?.get?.('content-type') || '');
          const raw = String(await res.text()).slice(0, 400000);
          const isHtml = ctype.includes('html') || /<\/(?:html|body|div|p|head)\b/i.test(raw.slice(0, 2000));
          const text = isHtml ? htmlToText(raw) : raw;
          const body =
            text.length > cap
              ? `${text.slice(0, cap)}\n… (truncated — ${text.length} chars total; call again with a higher max_chars, up to 50000)`
              : text;
          return `FETCHED ${finalUrl} (HTTP ${status}${ctype ? `, ${ctype.split(';')[0]}` : ''}):\n${body || '(empty page)'}`;
        } catch (e) {
          if (e?.name === 'AbortError') return `ERROR: fetch timed out after ${timeoutMs / 1000}s — the site may be slow or unreachable`;
          return `ERROR: fetch failed — ${e?.message || e}`;
        }
      },
    },
  ];
}
