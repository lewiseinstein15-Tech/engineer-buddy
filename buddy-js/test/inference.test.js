import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PROVIDERS, PROVIDER_BY_ID, STATUS, STATUS_VALUES } from '../src/inference/catalog.js';
import { resolveProviderAuth, setProviderSecret, clearProviderSecret, paths } from '../src/inference/secrets.js';
import { UsageTracker } from '../src/inference/usage.js';
import { createOpenAICompatibleGateway, normalizeOpenAIModel } from '../src/inference/openai.js';
import { ProviderRegistry, providerView } from '../src/inference/registry.js';
import { createGeminiGateway } from '../src/inference/gemini.js';
import { createCloudflareGateway } from '../src/inference/cloudflare.js';
import { createCohereGateway } from '../src/inference/cohere.js';
import { InferenceRouter, classifyTask, scoreCandidate } from '../src/inference/routing.js';
import {
  parseAwesomeFreeAi,
  parseFreeLlmApiHub,
  parseFreeLlmApiDeals,
  parseFreeAiToday,
  parseGatewayModelsYaml,
  parseMarkdownCatalog,
  mergeCandidates,
  safeHttps,
} from '../src/inference/discovery/parsers.js';
import { runDiscovery, applyDiscoveries, markVerified } from '../src/inference/discovery/index.js';
import { renderProviders, renderModels, renderProviderDetail, renderDiscovery } from '../src/inference/render.js';
import { GatewayRouter } from '../src/brain/router.js';
import { RateLimitError } from '../src/util.js';

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-inf-'));
}

async function withFetch(fake, fn) {
  const orig = globalThis.fetch;
  globalThis.fetch = fake;
  try {
    return await fn();
  } finally {
    globalThis.fetch = orig;
  }
}

function jsonResponse(obj, status = 200, headers = {}) {
  return new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', ...headers } });
}

const baseDef = {
  id: 'fake',
  name: 'Fake',
  adapter: 'openai',
  baseUrl: 'https://example.test/v1',
  auth: 'none',
  envKeys: [],
  accountEnvKeys: [],
  free: true,
  quota: {},
  capabilities: { text: true, streaming: true, tools: true, structured: true, vision: true, embeddings: true, reasoning: true, coding: true },
  models: [],
  modelDiscovery: true,
  status: STATUS.AVAILABLE,
  enabledByDefault: true,
  priority: 10,
  privacy: { retention: 'unknown', training: 'unknown', jurisdiction: 'unknown', notes: '' },
  notes: '',
  lastVerified: '2026-12-17',
};

test('catalog: ids are unique, statuses are known, and no credential is embedded', () => {
  const ids = new Set();
  for (const p of PROVIDERS) {
    assert.equal(ids.has(p.id), false, `duplicate provider id ${p.id}`);
    ids.add(p.id);
    assert.equal(STATUS_VALUES.has(p.status), true, `${p.id} has unknown status ${p.status}`);
    assert.equal(typeof p.auth, 'string');
    assert.ok(Array.isArray(p.envKeys));
    const text = JSON.stringify(p);
    assert.doesNotMatch(text, /sk-[A-Za-z0-9]{8,}/, `${p.id} looks like it embeds a key`);
    assert.doesNotMatch(text, /Bearer\s+[A-Za-z0-9._-]{8,}/, `${p.id} looks like it embeds a bearer token`);
  }
  assert.equal(PROVIDER_BY_ID.get('blockrun').free, true);
  assert.equal(PROVIDER_BY_ID.get('logfare').status, STATUS.DISCONTINUED);
  assert.equal(PROVIDER_BY_ID.get('modelscope').status, STATUS.RESTRICTED);
  assert.equal(PROVIDER_BY_ID.get('zai').free, false);
});

test('secrets: env wins, file is mode 0600, status never exposes the value', () => {
  const root = tmpRoot();
  const def = { ...baseDef, id: 'sectest', auth: 'required', envKeys: ['BUDDY_TEST_KEY'] };
  delete process.env.BUDDY_TEST_KEY;
  let auth = resolveProviderAuth(def, { root });
  assert.equal(auth.present, false);
  assert.equal(auth.status, 'missing');
  assert.equal(auth.values.apiKey, null);

  setProviderSecret(root, 'sectest', { apiKey: 'file-secret-123' });
  const file = paths.secrets(root);
  // Windows has no POSIX mode bits; the file is still created via O_EXCL+0600.
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  auth = resolveProviderAuth(def, { root });
  assert.equal(auth.present, true);
  assert.equal(auth.source, 'file');
  assert.equal(auth.values.apiKey, 'file-secret-123');
  assert.doesNotMatch(JSON.stringify({ ...auth, values: undefined }), /file-secret-123/);

  process.env.BUDDY_TEST_KEY = 'env-secret-456';
  auth = resolveProviderAuth(def, { root });
  assert.equal(auth.source, 'env:BUDDY_TEST_KEY');
  assert.equal(auth.values.apiKey, 'env-secret-456');
  delete process.env.BUDDY_TEST_KEY;

  assert.equal(clearProviderSecret(root, 'sectest'), true);
  assert.equal(resolveProviderAuth(def, { root }).present, false);
});

test('usage: rpm/rpd gates roll over and rate limits park the provider', () => {
  const root = tmpRoot();
  let now = Date.parse('2026-12-17T10:00:00Z');
  const u = new UsageTracker({ root, now: () => now });
  const quota = { rpm: 2, rpd: 3 };
  assert.equal(u.canAttempt('p', quota), true);
  u.record('p', { tokens: 10 });
  u.record('p', { tokens: 10 });
  assert.equal(u.canAttempt('p', quota), false);
  assert.match(u.exhaustedReason('p', quota), /rpm|minute/i);
  now += 61_000;
  assert.equal(u.canAttempt('p', quota), true);
  u.record('p', { tokens: 10 });
  assert.equal(u.canAttempt('p', quota), false);
  assert.match(u.exhaustedReason('p', quota), /daily/i);
  u.noteRateLimit('p', 30_000, { error: '429' });
  assert.equal(u.canAttempt('p', quota), false);
  assert.match(u.exhaustedReason('p', quota), /rate limited/i);
  now += 31_000;
  u.noteSuccess('p', { tokens: 5 });
  assert.equal(u.canAttempt('p', { rpm: 100 }), true);
  assert.equal(u.status('p', { quota: { rpm: 100 }, auth: { required: false, present: true } }), STATUS.AVAILABLE);

  const u2 = new UsageTracker({ root, now: () => now });
  assert.equal(u2.snapshot('p').lastSuccessAt, u.snapshot('p').lastSuccessAt);
});

test('usage: a recent failed probe is visible as unavailable', () => {
  const root = tmpRoot();
  const now = Date.parse('2026-12-17T10:00:00Z');
  const u = new UsageTracker({ root, now: () => now });
  u.noteProbe('p', { ok: false, error: 'boom' });
  assert.equal(u.status('p', { quota: {}, auth: { required: false, present: true } }), STATUS.TEMPORARILY_UNAVAILABLE);
  u.noteProbe('p', { ok: true });
  assert.equal(u.status('p', { quota: {}, auth: { required: false, present: true } }), STATUS.AVAILABLE);
});

test('openai adapter: buffered chat, usage, model discovery, embeddings and auth errors', async () => {
  const calls = [];
  const fake = async (url, init) => {
    calls.push({ url, init });
    if (String(url).endsWith('/models')) {
      return jsonResponse({ data: [{ id: 'free-model', context_length: 1000, capabilities: { tools: true, vision: true }, free: true }] });
    }
    if (String(url).endsWith('/embeddings')) {
      return jsonResponse({ model: 'embed', data: [{ embedding: [0.1, 0.2] }], usage: { prompt_tokens: 2, total_tokens: 2 } });
    }
    if (String(url).endsWith('/chat/completions')) {
      const body = JSON.parse(init.body);
      assert.equal(body.model, 'free-model');
      return jsonResponse({
        model: 'free-model',
        choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      });
    }
    return jsonResponse({ error: 'unexpected' }, 500);
  };
  await withFetch(fake, async () => {
    const gw = createOpenAICompatibleGateway(baseDef, { baseUrl: 'https://example.test/v1', apiKey: 'k', models: ['free-model'] });
    const models = await gw.listModels({ force: true });
    assert.equal(models[0].id, 'free-model');
    assert.equal(models[0].capabilities.tools, true);
    assert.equal(models[0].capabilities.vision, true);
    assert.equal(models[0].free, true);
    const out = await gw.chat([{ role: 'user', content: 'hi' }], { maxTokens: 10 });
    assert.equal(out.text, 'hello');
    assert.equal(out.gateway, 'fake');
    assert.equal(out.usage.totalTokens, 5);
    const emb = await gw.embeddings('hello', { model: 'embed' });
    assert.deepEqual(emb.embeddings, [[0.1, 0.2]]);
    assert.equal(emb.dimensions, 2);
  });
  assert.ok(calls.length >= 3);
});

test('openai adapter: 429 is RateLimitError and 401 is AUTH_REQUIRED', async () => {
  await withFetch(async () => new Response('', { status: 429, headers: { 'retry-after': '2' } }), async () => {
    const gw = createOpenAICompatibleGateway(baseDef, { baseUrl: 'https://example.test/v1', models: ['m'] });
    await assert.rejects(() => gw.chat([{ role: 'user', content: 'hi' }]), (e) => e instanceof RateLimitError && e.retryAfterMs === 2000);
  });
  await withFetch(async () => new Response('nope', { status: 401 }), async () => {
    const gw = createOpenAICompatibleGateway(baseDef, { baseUrl: 'https://example.test/v1', models: ['m'] });
    await assert.rejects(() => gw.chat([{ role: 'user', content: 'hi' }]), (e) => e.code === 'AUTH_REQUIRED');
  });
});

test('openai adapter: SSE streaming emits deltas', async () => {
  const sse = [
    'data: {"choices":[{"delta":{"content":"hel"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"lo"}}],"usage":{"prompt_tokens":1,"completion_tokens":2,"total_tokens":3}}\n\n',
    'data: [DONE]\n\n',
  ].join('');
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(sse));
      controller.close();
    },
  });
  await withFetch(async () => new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }), async () => {
    const gw = createOpenAICompatibleGateway(baseDef, { baseUrl: 'https://example.test/v1', models: ['m'] });
    const deltas = [];
    const out = await gw.chat([{ role: 'user', content: 'hi' }], { onDelta: (d) => deltas.push(d), maxTokens: 10 });
    assert.equal(out.text, 'hello');
    assert.equal(out.streamed, true);
    assert.deepEqual(deltas, ['hel', 'lo']);
  });
});

test('openai adapter: native tool calls are returned when the provider sends them', async () => {
  await withFetch(async () => jsonResponse({
    model: 'm',
    choices: [{ message: { content: '', tool_calls: [{ id: '1', type: 'function', function: { name: 'x', arguments: '{}' } }] }, finish_reason: 'tool_calls' }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  }), async () => {
    const gw = createOpenAICompatibleGateway(baseDef, { baseUrl: 'https://example.test/v1', models: ['m'] });
    const out = await gw.chat([{ role: 'user', content: 'hi' }], { tools: [{ type: 'function', function: { name: 'x' } }] });
    assert.equal(out.toolCalls[0].function.name, 'x');
    assert.equal(out.finishReason, 'tool_calls');
  });
});

test('native adapters: Gemini, Cloudflare and Cohere model lists normalize', async () => {
  const gem = { ...baseDef, id: 'gemini', adapter: 'gemini', baseUrl: 'https://g.test/v1beta/openai', nativeBaseUrl: 'https://g.test/v1beta' };
  await withFetch(async (url) => {
    assert.match(String(url), /\/models\?pageSize/);
    return jsonResponse({ models: [{ name: 'models/gemini-2.5-flash', displayName: 'Gemini', inputTokenLimit: 1000, outputTokenLimit: 100, supportedGenerationMethods: ['generateContent'] }] });
  }, async () => {
    const gw = createGeminiGateway(gem, { apiKey: 'k', models: [] });
    const models = await gw.listModels({ force: true });
    assert.equal(models[0].id, 'gemini-2.5-flash');
    assert.equal(models[0].context, 1000);
    assert.equal(models[0].capabilities.vision, true);
  });

  const cf = { ...baseDef, id: 'cloudflare', adapter: 'cloudflare', baseUrl: 'https://c.test/accounts/{account_id}/ai/v1', nativeBaseUrl: 'https://c.test/accounts/{account_id}/ai' };
  await withFetch(async (url) => {
    assert.match(String(url), /\/models\/search/);
    return jsonResponse({ result: [{ name: '@cf/meta/llama-3.1-8b-instruct', task: { name: 'Text Generation' }, properties: { max_input_tokens: 8192 } }] });
  }, async () => {
    const gw = createCloudflareGateway(cf, { apiKey: 'k', accountId: 'acct', models: [] });
    const models = await gw.listModels({ force: true });
    assert.equal(models[0].id, '@cf/meta/llama-3.1-8b-instruct');
    assert.equal(models[0].context, 8192);
  });

  const co = { ...baseDef, id: 'cohere', adapter: 'cohere', baseUrl: 'https://co.test/compatibility/v1', nativeBaseUrl: 'https://co.test/v1' };
  await withFetch(async (url) => {
    assert.match(String(url), /\/models\?page_size/);
    return jsonResponse({ models: [{ name: 'command-a-03-2025', endpoints: ['chat'], context_length: 256000 }] });
  }, async () => {
    const gw = createCohereGateway(co, { apiKey: 'k', models: [] });
    const models = await gw.listModels({ force: true });
    assert.equal(models[0].id, 'command-a-03-2025');
    assert.equal(models[0].context, 256000);
    assert.equal(models[0].capabilities.tools, true);
  });
});

test('routing: task classification, free-first, vision/tools/context filters and pin', () => {
  assert.equal(classifyTask({ messages: [{ role: 'user', content: 'fix this TypeScript bug' }] }), 'coding');
  assert.equal(classifyTask({ messages: [{ role: 'user', content: 'plan the architecture' }] }), 'reasoning');
  assert.equal(classifyTask({ messages: [{ role: 'user', content: 'what is this screenshot?' }] }), 'vision');
  assert.equal(classifyTask({ embeddings: true }), 'embeddings');

  const defs = {
    free: { ...baseDef, id: 'free', free: true, priority: 20, models: [] },
    paid: { ...baseDef, id: 'paid', free: false, priority: 5, models: [] },
    blind: { ...baseDef, id: 'blind', free: true, priority: 1, models: [] },
  };
  const models = [
    { id: 'free-code', provider: 'free', context: 128000, free: true, capabilities: { text: true, streaming: true, tools: true, vision: false, reasoning: true, coding: true }, available: true },
    { id: 'free-vision', provider: 'free', context: 128000, free: true, capabilities: { text: true, streaming: true, tools: true, vision: true, reasoning: true, coding: true }, available: true },
    { id: 'paid-code', provider: 'paid', context: 1000000, free: false, capabilities: { text: true, streaming: true, tools: true, vision: true, reasoning: true, coding: true }, available: true },
    { id: 'blind-text', provider: 'blind', context: 8000, free: true, capabilities: { text: true, streaming: true, tools: false, vision: false, reasoning: false, coding: false }, available: true },
  ];
  const registry = {
    models: () => models,
    definition: (id) => defs[id],
    gateway: () => ({ chat() {} }),
    auth: () => ({ required: false, present: true }),
    usage: { canAttempt: () => true },
  };
  const r = new InferenceRouter({ registry, config: { routing: {} } });
  const coding = r.select({ messages: [{ role: 'user', content: 'implement a function' }] });
  assert.equal(coding.task, 'coding');
  assert.equal(coding.chain[0], 'free');
  assert.equal(coding.models.free, 'free-code');
  assert.equal(coding.chain.includes('paid'), false);

  const paid = r.select({ messages: [{ role: 'user', content: 'implement a function' }], allowPaid: true });
  assert.equal(paid.chain.includes('paid'), true);
  assert.equal(paid.chain[0], 'free'); // free still leads

  const vision = r.select({ messages: [{ role: 'user', content: 'look at this image' }], hasImages: true });
  assert.equal(vision.chain[0], 'free');
  assert.equal(vision.models.free, 'free-vision');
  assert.equal(vision.chain.includes('paid'), false);

  const tools = r.select({ messages: [{ role: 'user', content: 'fix code' }], needsTools: true });
  assert.equal(tools.chain.includes('blind'), false);

  const long = r.select({ messages: [{ role: 'user', content: 'x'.repeat(200000) }], minContext: 100000 });
  assert.equal(long.chain.includes('blind'), false);

  const pinned = r.select({ messages: [{ role: 'user', content: 'fix code' }], pin: 'blind', pinModel: 'blind-text' });
  assert.equal(pinned.chain[0], 'blind');
  assert.equal(pinned.models.blind, 'blind-text');
});

test('routing: quota-exhausted and circuit-open providers are excluded', () => {
  const def = { ...baseDef, id: 'a', free: true, models: [] };
  const model = { id: 'm', provider: 'a', context: 1000, free: true, capabilities: { text: true, streaming: true }, available: true };
  const registry = {
    models: () => [model],
    definition: () => def,
    gateway: () => ({}),
    auth: () => ({ required: false, present: true }),
    usage: { canAttempt: () => false },
  };
  const r = new InferenceRouter({ registry, config: { routing: {} } });
  assert.deepEqual(r.select({ messages: [{ role: 'user', content: 'hi' }] }).chain, []);
  registry.usage.canAttempt = () => true;
  const open = new InferenceRouter({ registry, config: { routing: {} }, router: { healthSnapshot: () => [{ name: 'a', circuitOpen: true }], latency: new Map() } });
  assert.deepEqual(open.select({ messages: [{ role: 'user', content: 'hi' }] }).chain, []);
});

test('router integration: auto selection passes the chosen model and an explicit chain wins', async () => {
  const seen = [];
  const fake = (name) => ({
    name,
    vision: true,
    async chat(messages, opts) {
      seen.push({ name, model: opts.model });
      return { text: `${name}:${opts.model || 'default'}`, model: opts.model || 'default', gateway: name };
    },
  });
  const inference = {
    registry: { definition: () => ({ quota: {} }) },
    select: () => ({ task: 'coding', chain: ['b'], models: { b: 'b-model' }, selected: [{ provider: 'b', model: 'b-model' }] }),
  };
  const r = new GatewayRouter(new Map([['a', fake('a')], ['b', fake('b')]]), {
    gatewayOrder: ['a', 'b'],
    inference,
    autoRoute: true,
  });
  const out = await r.chat([{ role: 'user', content: 'fix code' }], { maxTokens: 10 });
  assert.equal(out.gateway, 'b');
  assert.equal(seen[0].model, 'b-model');
  assert.equal(out.inference.task, 'coding');

  seen.length = 0;
  const out2 = await r.chat([{ role: 'user', content: 'fix code' }], { chain: ['a'], maxTokens: 10 });
  assert.equal(out2.gateway, 'a');
  assert.equal(seen[0].model, undefined);
});

test('router integration: a local usage gate skips an exhausted provider', async () => {
  let calls = 0;
  const fake = {
    name: 'a',
    vision: false,
    async chat() { calls++; return { text: 'ok', model: 'm', gateway: 'a' }; },
  };
  const usage = { canAttempt: () => false, exhaustedReason: () => 'local quota', record() {}, noteSuccess() {} };
  const r = new GatewayRouter(new Map([['a', fake]]), { gatewayOrder: ['a'], usage, maxRoundTrips: 1 });
  await assert.rejects(() => r.chat([{ role: 'user', content: 'hi' }]), /local quota/);
  assert.equal(calls, 0);
});

test('discovery parsers: structured catalogues normalize and mark unverified', () => {
  const awesome = parseAwesomeFreeAi(
    [
      { id: 'perm', name: 'Permanent', cat: 'llm', tier: 'permanent', base_url: 'https://api.perm.test/v1', free: 'free tier', limits: '10 rpm', openai_compatible: true, card: false, checked: '2026-12-17' },
      { id: 'trial', name: 'Trial', cat: 'llm', tier: 'trial', base_url: 'https://api.trial.test/v1', free: 'trial credits', openai_compatible: true, card: true },
    ],
    [{ provider: 'perm', model: 'm1', how: '$0 endpoint' }, { provider: 'trial', model: 'm2', how: 'paid' }]
  );
  assert.equal(awesome.length, 2);
  assert.equal(awesome[0].free, true);
  assert.equal(awesome[0].openaiCompatible, true);
  assert.equal(awesome[0].models[0].free, true);
  assert.equal(awesome[1].free, false);
  assert.equal(awesome[0].status, 'UNVERIFIED');

  const hub = parseFreeLlmApiHub({ providers: [{ id: 'h', name: 'H', api_base_url: 'https://api.h.test/v1', api_format: 'openai-chat', limits: { summary: 'Free plan' }, models: [{ id: 'hm' }], sources: ['https://h.test/docs'] }] });
  assert.equal(hub[0].baseUrl, 'https://api.h.test/v1');
  assert.equal(hub[0].models[0].id, 'hm');

  const deals = parseFreeLlmApiDeals({ entries: [{ id: 'd', provider: 'D', model: 'dm', title_en: 'Free model', summary_en: 'Free forever', source_url: 'https://d.test', tags: ['free'], card_needed: false }] });
  assert.equal(deals[0].free, true);
  assert.equal(deals[0].category, 'offer');

  const today = parseFreeAiToday(
    { models: [{ id: 'tm', name: 'T', contextWindow: 1000, outputModalities: ['text'], visionSupport: true, toolCalling: true, routes: [{ providerId: 'tp', providerName: 'TP', apiFormat: 'openai', requiresApiKey: true, status: 'limited', freeQuotaValue: 10, freeQuotaUnit: 'RPM', sourceUrl: 'https://tp.test' }] }] },
    { providers: [{ id: 'tp', name: 'TP', websiteUrl: 'https://tp.test', hasFreeTier: true }] }
  );
  assert.equal(today[0].id, 'tp');
  assert.equal(today[0].models[0].capabilities.vision, true);
  assert.equal(today[0].auth, 'required');

  const yaml = parseGatewayModelsYaml(`models:
  llama:
    capabilities:
      supports_tools: true
      supports_vision: false
      supports_streaming: true
    fallbacks:
    - provider: openrouter
      model: meta/llama:free
    _meta:
      name: llama
      context: 131K
      rate_limit: Daily
`);
  assert.equal(yaml[0].id, 'llama');
  assert.equal(yaml[0].capabilities.supports_tools, true);
  assert.equal(yaml[0].fallbacks[0].provider, 'openrouter');
  assert.equal(yaml[0].context, '131K');
});

test('discovery parsers: markdown excludes coding harnesses and keeps API leads', () => {
  const md = `# Free LLMs
| Provider | API | Free |
|---|---|---|
| [Groq](https://console.groq.com/docs) | https://api.groq.com/openai/v1 | yes |
| [Aider](https://aider.chat) | https://api.aider.test/v1 | yes |
| [Cerebras](https://inference-docs.cerebras.ai) | https://api.cerebras.ai/v1 | free |
`;
  const rows = parseMarkdownCatalog(md, { source: 'test', sourceUrl: 'https://github.com/x/y' });
  assert.ok(rows.some((r) => r.id === 'groq' || r.name.toLowerCase().includes('groq')));
  assert.equal(rows.some((r) => r.id === 'aider'), false);
  assert.equal(rows.every((r) => r.status === 'UNVERIFIED'), true);
});

test('discovery: run, apply, and verify keep third-party entries UNVERIFIED', async () => {
  const root = tmpRoot();
  const fake = async (url) => {
    if (String(url).includes('providers.json')) {
      return jsonResponse({ providers: [{ id: 'newprov', name: 'New Provider', api_base_url: 'https://api.newprov.test/v1', api_format: 'openai-chat', limits: { summary: 'Free tier' }, models: [{ id: 'npm' }], sources: ['https://newprov.test/docs'] }] });
    }
    return new Response('not found', { status: 404 });
  };
  const report = await runDiscovery({
    root,
    fetchImpl: fake,
    sources: [{ id: 'test-hub', name: 'Test Hub', kind: 'hub', providersUrl: 'https://source.test/providers.json' }],
    timeoutMs: 2000,
  });
  assert.equal(report.summary.sourcesOk, 1);
  assert.equal(report.candidates.length, 1);
  assert.equal(report.candidates[0].status, 'UNVERIFIED');
  assert.equal(fs.existsSync(paths.discoveries(root)), true);

  const applied = applyDiscoveries(root, report);
  assert.equal(applied.added, 1);
  const cat = JSON.parse(fs.readFileSync(paths.catalogue(root), 'utf8'));
  assert.equal(cat.providers.newprov.status, 'UNVERIFIED');
  assert.equal(cat.providers.newprov.verified, false);
  assert.equal(cat.providers.newprov.enabledByDefault, false);

  markVerified(root, 'newprov', { ok: true, status: 'AVAILABLE', models: [{ id: 'npm', capabilities: { text: true } }] });
  const cat2 = JSON.parse(fs.readFileSync(paths.catalogue(root), 'utf8'));
  assert.equal(cat2.providers.newprov.verified, true);
  assert.equal(cat2.providers.newprov.status, 'AVAILABLE');
});

test('render: provider/model/discovery tables are non-empty and honest', () => {
  const rows = [{ id: 'blockrun', status: STATUS.AVAILABLE, enabled: true, free: true, auth: { present: false, required: false }, modelCount: 9, quota: { rpm: 10 }, usage: {}, docsUrl: 'https://blockrun.ai/free' }];
  const t = renderProviders(rows);
  assert.match(t, /blockrun/);
  assert.match(t, /AVAILABLE/);
  assert.match(t, /10\/min/);
  const m = renderModels([{ provider: 'blockrun', id: 'm', context: 1000, capabilities: { text: true, vision: true }, free: true, name: 'M' }]);
  assert.match(m, /blockrun/);
  assert.match(m, /vision/);
  const d = renderDiscovery({ generatedAt: 'now', summary: { sources: 1, sourcesOk: 1, providers: 1, offers: 0, newProviders: 0, observations: 0, changedProviders: 0, newModels: 0, disappeared: 0 }, sources: [], changes: {} });
  assert.match(d, /UNVERIFIED/);
});

test('registry: provider views never expose credential values and keep the model list', () => {
  const root = tmpRoot();
  const old = process.env.GROQ_API_KEY;
  delete process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = 'gsk_super_secret_value';
  try {
    const reg = new ProviderRegistry({ root, config: { providers: {} } });
    const view = providerView(reg, 'groq');
    assert.equal(view.auth.present, true);
    assert.equal(view.status, STATUS.AVAILABLE);
    assert.equal(view.auth.values, undefined);
    assert.equal(JSON.stringify(view).includes('gsk_super_secret_value'), false);
    assert.ok(Array.isArray(view.models));
    assert.equal(view.modelCount, view.models.length);
    const available = reg.models({ provider: 'groq', availableOnly: true });
    assert.ok(available.length > 0, 'a key-required provider with a key is available');
    delete process.env.GROQ_API_KEY;
    const regNoKey = new ProviderRegistry({ root, config: { providers: {} } });
    assert.equal(regNoKey.models({ provider: 'groq', availableOnly: true }).length, 0, 'no key means no available model');
    process.env.GROQ_API_KEY = 'gsk_super_secret_value';
    const blockrun = reg.models({ provider: 'blockrun', availableOnly: true });
    assert.ok(blockrun.length > 0, 'keyless blockrun is available');
  } finally {
    if (old === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = old;
  }
});

test('openai normalization: paid pricing is never labelled free and features stay per model', () => {
  const paid = normalizeOpenAIModel({ id: 'paid-model', pricing: { input: 1.2, output: 3.4 }, capabilities: { tools: true }, features: ['vision'] });
  assert.equal(paid.free, false);
  assert.equal(paid.capabilities.tools, true);
  assert.equal(paid.capabilities.vision, true);
  const free = normalizeOpenAIModel({ id: 'free-model', billing_mode: 'free', capabilities: { tools: true } });
  assert.equal(free.free, true);
  assert.equal(free.capabilities.tools, true);
  const unknown = normalizeOpenAIModel({ id: 'unknown-model' });
  assert.equal(unknown.free, null);
  assert.equal(unknown.capabilities.tools, false, 'provider-wide capability claims must not leak onto a model');
});

test('openai adapter: tools are omitted when the chosen model cannot use them', async () => {
  let seen = null;
  const fake = async (url, opts) => {
    seen = JSON.parse(opts.body);
    return jsonResponse({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: { total_tokens: 3 } });
  };
  const def = { ...baseDef, models: [{ id: 'm', free: true, capabilities: { text: true, streaming: true, tools: false, structured: false, vision: false } }] };
  const gw = createOpenAICompatibleGateway(def, { baseUrl: def.baseUrl, models: ['m'] }, {});
  await withFetch(fake, () => gw.chat([{ role: 'user', content: 'hi' }], { tools: [{ type: 'function', function: { name: 'x' } }], model: 'm' }));
  assert.equal(seen.tools, undefined);
});

test('openai adapter: streamed native tool calls are accumulated', async () => {
  const sse = [
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"get_","arguments":"{\\"a\\""}}]}}]}',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"weather","arguments":":1}"}}]}}]}',
    'data: [DONE]',
    '',
  ].join('\n\n');
  const fake = async () => new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const def = { ...baseDef, models: [{ id: 'm', free: true, capabilities: { text: true, streaming: true, tools: true, structured: false, vision: false } }] };
  const gw = createOpenAICompatibleGateway(def, { baseUrl: def.baseUrl, models: ['m'] }, {});
  const out = await withFetch(fake, () => gw.chat([{ role: 'user', content: 'hi' }], { tools: [{ type: 'function', function: { name: 'get_weather' } }], model: 'm', onDelta: () => {} }));
  assert.equal(out.text, '');
  assert.equal(out.toolCalls.length, 1);
  assert.equal(out.toolCalls[0].function.name, 'get_weather');
  assert.equal(out.toolCalls[0].function.arguments, '{"a":1}');
});

test('routing: an unclassified model is not selected while allowPaid is off', () => {
  const models = [{ provider: 'u', id: 'unknown', free: null, context: 100000, capabilities: { text: true } }];
  const registry = { models: () => models, definition: () => ({ id: 'u', free: true, auth: 'none', status: STATUS.AVAILABLE, quota: {} }), gateway: () => ({}), auth: () => ({ present: false }), usage: { canAttempt: () => true }, order: () => ['u'] };
  const router = new InferenceRouter({ registry, config: { routing: { mode: 'auto', allowPaid: false } } });
  const sel = router.select({ messages: [{ role: 'user', content: 'write a function' }] });
  assert.equal(sel.chain.length, 0);
  assert.match(sel.reason, /no eligible model/i);
});

test('discovery: conflicting source claims are surfaced, not silently chosen', () => {
  const merged = mergeCandidates([
    { id: 'p', name: 'P', baseUrl: 'https://a.example/v1', free: true, models: [], source: 'a' },
    { id: 'p', name: 'P', baseUrl: 'https://b.example/v1', free: false, models: [], source: 'b' },
  ]);
  assert.equal(merged.length, 1);
  assert.ok(merged[0].conflicts.some((c) => c.field === 'baseUrl'));
  assert.ok(merged[0].conflicts.some((c) => c.field === 'free'));
});

test('render: provider detail lists models, capabilities and the last check', () => {
  const view = {
    id: 'x', name: 'X', status: STATUS.AVAILABLE, enabled: true, free: true,
    auth: { present: false, required: false }, quota: { rpm: 1 }, usage: {}, lastCheckAt: '2026-12-18T00:00:00.000Z',
    modelCount: 1, capabilities: { text: true, tools: true },
    models: [{ id: 'm1', free: true, context: 1000, capabilities: { text: true, tools: true } }],
    docsUrl: 'https://x.test', lastVerified: '2026-12-18', privacy: {},
  };
  const text = renderProviderDetail(view);
  assert.match(text, /last check/);
  assert.match(text, /m1/);
  assert.match(text, /text,tools/);
});

test('registry: disable removes a keyless provider from the routable set', () => {
  const root = tmpRoot();
  const reg = new ProviderRegistry({ root, config: { providers: {} } });
  assert.ok(reg.gateway('blockrun'));
  reg.setEnabled('blockrun', false);
  assert.equal(reg.gateway('blockrun'), null);
  assert.equal(reg.models({ provider: 'blockrun', availableOnly: true }).length, 0);
});

test('registry: custom header values are not exposed in the provider view', () => {
  const root = tmpRoot();
  const reg = new ProviderRegistry({ root, config: { providers: { blockrun: { headers: { authorization: 'Bearer should-not-leak' } } } } });
  const view = providerView(reg, 'blockrun');
  assert.equal(view.headers, undefined);
  assert.deepEqual(view.headerNames, ['authorization']);
  assert.equal(JSON.stringify(view).includes('should-not-leak'), false);
});


test('discovery: safeHttps refuses private and credentialed URLs', () => {
  assert.ok(safeHttps('https://api.example.com/v1'));
  for (const bad of [
    'http://api.example.com/v1',
    'https://localhost/v1',
    'https://127.0.0.1/v1',
    'https://10.1.2.3/v1',
    'https://172.16.0.1/v1',
    'https://192.168.1.1/v1',
    'https://169.254.169.254/latest',
    'https://[::1]/v1',
    'https://[fd00::1]/v1',
    'https://metadata.google.internal/v1',
    'https://user:pass@example.com/v1',
  ]) assert.equal(safeHttps(bad), '', bad);
});
