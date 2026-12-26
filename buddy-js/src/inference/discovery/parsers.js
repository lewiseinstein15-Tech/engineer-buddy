// parsers.js — parse the discovery catalogues into one conservative shape.
//
// Third-party repositories are untrusted input. Parsers never execute code,
// never invent a base URL, and mark every result UNVERIFIED. A candidate only
// becomes usable after an endpoint probe (see discovery/index.js).

export function slug(s) {
  return String(s || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

export function safeHttps(url) {
  try {
    const u = new URL(String(url || '').trim());
    if (u.protocol !== 'https:') return '';
    if (u.username || u.password) return '';
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host || host === 'localhost' || host.endsWith('.localhost')) return '';
    if (/^(0x[0-9a-f]+|\d+)$/.test(host)) return '';
    if (host.endsWith('.local') || host.endsWith('.internal')) return '';
    if (host.includes(':') && (host === '::1' || /^(fc|fd|fe8|fe9|fea|feb)/.test(host) || host.startsWith('::ffff:'))) return '';
    if (/^(127\.|0\.|10\.|192\.168\.|169\.254\.)/.test(host)) return '';
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return '';
    if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) return '';
    return u.href;
  } catch {
    return '';
  }
}

function clean(s, max = 600) {
  return String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function model(id, over = {}) {
  if (!id) return null;
  return {
    id: String(id).trim(),
    name: clean(over.name || id, 160),
    context: Number.isFinite(over.context) ? over.context : null,
    maxOutput: Number.isFinite(over.maxOutput) ? over.maxOutput : null,
    free: over.free ?? null,
    capabilities: {
      text: over.text !== false,
      streaming: over.streaming !== false,
      tools: over.tools === true,
      structured: over.structured === true,
      vision: over.vision === true,
      embeddings: over.embeddings === true,
      reasoning: over.reasoning === true,
      coding: over.coding === true,
    },
    source: over.source || 'discovery',
    verified: false,
  };
}

const ALIASES = new Map([
  ['google', 'gemini'],
  ['google-ai-studio', 'gemini'],
  ['cloudflare-workers-ai', 'cloudflare'],
  ['zhipu', 'zai'],
  ['zhipu-bigmodel', 'zai'],
  ['kilo-gateway', 'kilo'],
]);

function candidate(over = {}) {
  const rawId = over.id || slug(over.name);
  const id = ALIASES.get(rawId) || rawId;
  return {
    id,
    name: clean(over.name || id, 160),
    category: over.category || 'llm',
    baseUrl: (safeHttps(over.baseUrl) || '').replace(/%7B/gi, '{').replace(/%7D/gi, '}'),
    docsUrl: safeHttps(over.docsUrl) || '',
    signupUrl: safeHttps(over.signupUrl) || '',
    evidenceUrl: safeHttps(over.evidenceUrl) || '',
    openaiCompatible: over.openaiCompatible ?? null,
    auth: over.auth || 'unknown',
    free: over.free ?? null,
    freeTier: clean(over.freeTier || '', 600),
    quotaText: clean(over.quotaText || '', 400),
    cardRequired: over.cardRequired ?? null,
    restrictions: clean(over.restrictions || '', 400),
    models: (over.models || []).filter(Boolean),
    source: over.source || 'discovery',
    sources: over.sources || [],
    confidence: over.confidence || 'unverified',
    fetchedAt: over.fetchedAt || new Date().toISOString(),
    status: 'UNVERIFIED',
    verified: false,
    needsEndpoint: !over.baseUrl,
    conflicts: [],
  };
}

function dedupeModels(models) {
  const seen = new Set();
  const out = [];
  for (const m of models || []) {
    if (!m?.id || seen.has(m.id)) continue;
    seen.add(m.id);
    out.push(m);
  }
  return out;
}

/** KhairallahA/awesome-free-ai: data/providers.json + data/models.json */
export function parseAwesomeFreeAi(providers, models) {
  const list = Array.isArray(providers) ? providers : [];
  const modelList = Array.isArray(models) ? models : [];
  const byProvider = new Map();
  for (const m of modelList) {
    const key = slug(m.provider || '');
    if (!key || !m.model) continue;
    if (!byProvider.has(key)) byProvider.set(key, []);
    byProvider.get(key).push(model(m.model, { free: /free|\$0/i.test(String(m.how || '')), source: 'awesome-free-ai' }));
  }
  return list.map((p) => {
    const id = slug(p.id || p.name);
    return candidate({
      id,
      name: p.name || id,
      category: p.cat || 'llm',
      baseUrl: p.base_url,
      docsUrl: p.evidence_url || p.url,
      evidenceUrl: p.evidence_url || p.url,
      openaiCompatible: p.openai_compatible === true,
      auth: p.card === false ? 'unknown' : 'unknown',
      free: p.tier === 'permanent' || p.tier === 'renewable' ? true : p.tier === 'trial' ? false : /free/i.test(String(p.free || '')),
      freeTier: p.free,
      quotaText: p.limits,
      cardRequired: p.card,
      models: dedupeModels(byProvider.get(id) || byProvider.get(slug(p.name)) || []),
      source: 'awesome-free-ai',
      sources: [p.evidence_url || p.url].filter(Boolean),
      confidence: p.checked ? 'likely' : 'unverified',
      fetchedAt: p.checked || undefined,
    });
  });
}

/** SidSharma010/free-llm-api-hub: providers.json */
export function parseFreeLlmApiHub(json) {
  const rows = Array.isArray(json?.providers) ? json.providers : [];
  return rows.map((p) => candidate({
    id: slug(p.id || p.name),
    name: p.name || p.id,
    baseUrl: p.api_base_url,
    docsUrl: p.docs_url,
    signupUrl: p.signup_url,
    openaiCompatible: p.api_format === 'openai-chat',
    auth: 'required',
    free: /free/i.test(String(p.limits?.summary || '')) ? true : null,
    freeTier: p.limits?.summary || '',
    quotaText: p.limits?.summary || '',
    cardRequired: p.card_required,
    models: (p.models || []).map((m) => model(m.id, { source: 'free-llm-api-hub' })),
    source: 'free-llm-api-hub',
    sources: p.sources || [],
    confidence: p.last_verified ? 'likely' : 'unverified',
    fetchedAt: p.last_verified || undefined,
  }));
}

/** RomeroYang/free-llm-api-deals: deals.json */
export function parseFreeLlmApiDeals(json) {
  const rows = Array.isArray(json?.entries) ? json.entries : [];
  return rows.map((e) => candidate({
    id: slug(e.id || `${e.provider}-${e.model}`),
    name: `${e.provider || 'Unknown'} — ${e.model || e.title_en || e.title || 'offer'}`,
    category: 'offer',
    baseUrl: '',
    docsUrl: e.source_url,
    evidenceUrl: e.source_url,
    openaiCompatible: e.openai_compatible === true,
    auth: 'unknown',
    free: /free|\$0|free/i.test(`${e.title_en || ''} ${e.summary_en || ''} ${(e.tags || []).join(' ')}`),
    freeTier: e.summary_en || e.summary || '',
    quotaText: [e.rpm ? `${e.rpm} RPM` : '', e.rpd ? `${e.rpd} RPD` : ''].filter(Boolean).join(', '),
    cardRequired: e.card_needed,
    models: e.model ? [model(e.model, { free: true, source: 'free-llm-api-deals' })] : [],
    source: 'free-llm-api-deals',
    sources: [e.source_url].filter(Boolean),
    confidence: e.stale ? 'stale' : 'likely',
    fetchedAt: e.verified_at || undefined,
  }));
}

/** freeai.today: /api/models/free + /api/providers */
export function parseFreeAiToday(modelsJson, providersJson) {
  const providers = new Map((Array.isArray(providersJson?.providers) ? providersJson.providers : []).map((p) => [p.id, p]));
  const groups = new Map();
  for (const m of Array.isArray(modelsJson?.models) ? modelsJson.models : []) {
    const routes = Array.isArray(m.routes) ? m.routes : [];
    for (const r of routes) {
      const pid = r.providerId || m.providerId;
      if (!pid) continue;
      if (!groups.has(pid)) groups.set(pid, { provider: providers.get(pid) || {}, models: [], routes: [] });
      const g = groups.get(pid);
      g.routes.push(r);
      g.models.push(model(m.id, {
        name: m.name,
        context: m.contextWindow,
        maxOutput: m.maxOutputTokens,
        free: true,
        text: Array.isArray(m.outputModalities) ? m.outputModalities.includes('text') : true,
        vision: m.visionSupport === true,
        tools: m.toolCalling === true,
        structured: m.structuredOutput === true,
        reasoning: m.reasoningSupport === true,
        coding: m.codingCapability === true,
        source: 'freeai.today',
      }));
    }
  }
  return [...groups.entries()].map(([pid, g]) => {
    const p = g.provider || {};
    const firstRoute = g.routes[0] || {};
    return candidate({
      id: slug(pid),
      name: p.name || firstRoute.providerName || pid,
      category: p.category || 'direct_api',
      baseUrl: '',
      docsUrl: p.apiDocsUrl || p.websiteUrl || firstRoute.sourceUrl,
      signupUrl: p.websiteUrl,
      evidenceUrl: firstRoute.sourceUrl,
      openaiCompatible: /openai/i.test(String(firstRoute.apiFormat || '')),
      auth: firstRoute.requiresApiKey ? 'required' : 'unknown',
      free: true,
      freeTier: [firstRoute.freeQuotaValue ? `${firstRoute.freeQuotaValue} ${firstRoute.freeQuotaUnit || ''}` : '', firstRoute.status || ''].filter(Boolean).join(' · '),
      quotaText: [firstRoute.rateLimitRpm ? `${firstRoute.rateLimitRpm} RPM` : '', firstRoute.dailyLimit ? `${firstRoute.dailyLimit} RPD` : ''].filter(Boolean).join(', '),
      cardRequired: firstRoute.requiresPaymentMethod,
      restrictions: p.termsRestrictions || '',
      models: dedupeModels(g.models),
      source: 'freeai.today',
      sources: [p.apiDocsUrl, firstRoute.sourceUrl].filter(Boolean),
      confidence: firstRoute.verificationConfidence || 'likely',
      fetchedAt: firstRoute.lastVerifiedAt || undefined,
    });
  });
}

/** MrFadiAi/free-llm-gateway: models.yaml (a deliberately narrow scanner). */
export function parseGatewayModelsYaml(text) {
  const lines = String(text || '').split('\n');
  const out = [];
  let current = null;
  let section = '';
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const top = /^  ([A-Za-z0-9._/-]+):\s*$/.exec(line);
    if (top) {
      if (current) out.push(current);
      current = { id: top[1], name: top[1], capabilities: {}, fallbacks: [], context: null, rateLimit: '', modality: '', source: 'free-llm-gateway' };
      section = '';
      continue;
    }
    if (!current) continue;
    if (/^\s{4}capabilities:\s*$/.test(line)) { section = 'capabilities'; continue; }
    if (/^\s{4}fallbacks:\s*$/.test(line)) { section = 'fallbacks'; continue; }
    if (/^\s{4}_meta:\s*$/.test(line)) { section = 'meta'; continue; }
    // A fallback list item is four spaces + "-"; only a four-space KEY starts
    // a new section. Resetting on the dash swallowed every fallback.
    if (/^\s{4}\S/.test(line) && !/^\s{4}-/.test(line)) section = '';
    if (section === 'capabilities') {
      const m = /^\s{6}(supports_[a-z_]+):\s*(true|false)\s*$/.exec(line);
      if (m) current.capabilities[m[1]] = m[2] === 'true';
    } else if (section === 'fallbacks') {
      const p = /^\s{4,6}-?\s*provider:\s*([A-Za-z0-9._-]+)/.exec(line);
      if (p) current.fallbacks.push({ provider: p[1] });
      const m = /^\s{6,8}model:\s*(.+?)\s*$/.exec(line);
      if (m && current.fallbacks.length) current.fallbacks[current.fallbacks.length - 1].model = m[1];
    } else if (section === 'meta') {
      const m = /^\s{6}(name|context|modality|rate_limit):\s*(.+?)\s*$/.exec(line);
      if (m) {
        if (m[1] === 'name') current.name = m[2];
        if (m[1] === 'context') current.context = m[2];
        if (m[1] === 'modality') current.modality = m[2];
        if (m[1] === 'rate_limit') current.rateLimit = m[2];
      }
    }
  }
  if (current) out.push(current);
  return out;
}

/** Generic README scanner: links + table rows, never an inferred API URL. */
export function parseMarkdownCatalog(text, { source = 'markdown', sourceUrl = '' } = {}) {
  const src = String(text || '').slice(0, 400000);
  const found = new Map();
  // Coding harnesses and chat UIs are not inference providers. A catalogue
  // link to Aider/Cline/OpenHands is useful reading, not a provider we can
  // call; including them made discovery look like it had 400 providers.
  const NOT_PROVIDER = /\b(aider|cline|continue|cursor|codex|goose|copilot|openhands|crush|opencode|windsurf|roo code|claude code|qwen code|kilo code|zed|devin|sweep|sourcegraph|cody|tabnine|codeium|blackbox|lm studio)\b/i;
  const add = (name, url, extra = {}) => {
    const safe = safeHttps(url);
    if (!safe || !name) return;
    const n = clean(name, 120);
    if (!n || /^(github|discord|license|contributing|awesome|back to top|source|docs?)$/i.test(n)) return;
    if (NOT_PROVIDER.test(n) || NOT_PROVIDER.test(safe)) return;
    if (!/(api|llm|chat|inference|model|openai|complet|provider|free)/i.test(`${n} ${extra.context || ''} ${safe}`)) return;
    const key = `${slug(n)}|${safe}`;
    if (found.has(key)) return;
    // A row that points at /v1 or api.* is an endpoint, not just docs.
    const looksApi = /^https:\/\/[^/]+\/(?:v1(?:\/|$)|api\/|openai|compatible|inference)|^https:\/\/api\./i.test(safe);
    found.set(key, candidate({
      id: slug(n),
      name: n,
      docsUrl: looksApi ? '' : safe,
      evidenceUrl: safe,
      baseUrl: looksApi ? safe : '',
      free: /free/i.test(n) || /free/i.test(extra.context || ''),
      freeTier: clean(extra.context || '', 300),
      source,
      sources: [sourceUrl, safe].filter(Boolean),
      confidence: 'unverified',
      needsEndpoint: true,
    }));
  };
  const linkRe = /\[([^\]]{2,120})\]\((https?:\/\/[^)\s]+)\)/g;
  let m;
  while ((m = linkRe.exec(src)) !== null) add(m[1], m[2]);
  for (const line of src.split('\n')) {
    if (!line.includes('|') || !/free|api|llm|inference|provider/i.test(line)) continue;
    const cells = line.split('|').map((c) => c.trim()).filter(Boolean);
    if (cells.length < 2) continue;
    const link = /\[([^\]]{2,120})\]\((https?:\/\/[^)\s]+)\)/.exec(line) || /(https?:\/\/[^\s|)]+)/.exec(line);
    if (!link) continue;
    // Prefer the API cell over the docs cell; the old code took the first URL
    // (docs) and named the row after whichever cell was not a URL ("yes").
    const api = cells.map((c) => /(https?:\/\/[^\s|)]+)/.exec(c)?.[1]).find((u) => u && /\/v1(?:\/|$)|api\.|openai|compatible|inference/i.test(u));
    const name = link[1] || cells.find((c) => !/^https?:/.test(c)) || '';
    add(name, api || link[2] || link[1], { context: cells.join(' · ') });
  }
  return [...found.values()].slice(0, 250);
}

/** Merge duplicate candidates from multiple sources. */
export function mergeCandidates(candidates) {
  const byId = new Map();
  for (const c of candidates || []) {
    if (!c?.id) continue;
    const prev = byId.get(c.id);
    if (!prev) {
      byId.set(c.id, { ...c, models: dedupeModels(c.models), sources: [...new Set(c.sources || [])], conflicts: Array.isArray(c.conflicts) ? c.conflicts : [] });
      continue;
    }
    prev.models = dedupeModels([...(prev.models || []), ...(c.models || [])]);
    prev.sources = [...new Set([...(prev.sources || []), ...(c.sources || []), c.source])];
    const conflict = (field, a, b) => {
      if (a == null || b == null) return;
      const av = String(a).trim();
      const bv = String(b).trim();
      if (!av || !bv || av === bv) return;
      const key = `${field}:${av}|${bv}`;
      if (!Array.isArray(prev.conflicts)) prev.conflicts = [];
      if (!prev.conflicts.some((x) => x.key === key)) prev.conflicts.push({ key, field, values: [av, bv], sources: [prev.source, c.source].filter(Boolean) });
    };
    conflict('baseUrl', prev.baseUrl, c.baseUrl);
    conflict('free', prev.free, c.free);
    conflict('freeTier', prev.freeTier, c.freeTier);
    conflict('quotaText', prev.quotaText, c.quotaText);
    if (!prev.baseUrl && c.baseUrl) prev.baseUrl = c.baseUrl;
    if (!prev.docsUrl && c.docsUrl) prev.docsUrl = c.docsUrl;
    if (prev.free == null && c.free != null) prev.free = c.free;
    if (!prev.freeTier && c.freeTier) prev.freeTier = c.freeTier;
    if (!prev.quotaText && c.quotaText) prev.quotaText = c.quotaText;
    if (prev.openaiCompatible == null && c.openaiCompatible != null) prev.openaiCompatible = c.openaiCompatible;
    if (prev.confidence === 'unverified' && c.confidence !== 'unverified') prev.confidence = c.confidence;
    prev.needsEndpoint = !prev.baseUrl;
  }
  return [...byId.values()];
}
