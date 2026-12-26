# Free hosted inference

Buddy Code can use several legitimate free-tier inference services through one
provider registry, one routing layer and one model catalogue. The registry
never invents an endpoint, never turns a missing credential into a fake
adapter, and never treats third-party discovery data as verified.

This document describes the integration as it exists in the code, not a wish
list. "Live-verified" means a request was made against the real endpoint on
the date shown. "Structural" means the adapter and documented request shape
were checked, but no credential was available for a real completion.

## Quick start

```bash
buddy providers                       # status, auth, quota, usage, last check
buddy providers --all                 # include discontinued entries
buddy providers show blockrun         # capabilities + catalogue
buddy providers probe blockrun        # live /models + tiny chat probe
buddy providers probe --all           # probe every enabled provider
buddy models --free --available       # only routable free models
buddy models --capability vision      # capability search
buddy models --select --task coding   # show the scored routing chain
buddy discover                        # fetch public catalogues (read-only)
buddy discover --apply                # add new entries as UNVERIFIED
buddy providers verify <id>           # live probe, then allow enabling
buddy providers enable <id>
```

The REPL has the same management surface:

```text
/providers
/provider blockrun
/provider enable groq
/provider disable duckai
/models --provider blockrun --capability vision --available
/models --free
/use blockrun poolside/laguna-xs-2.1
```

No command ever prints a credential. Keys are resolved from the environment
first, then from `.buddy/inference/secrets.json` (mode `0600`, gitignored).
`providers --json` and `providers show` expose only `required`, `present`,
`source`, `missing` and `status` for auth.

## Architecture

```text
                 ┌──────────────────────────────┐
                 │  src/inference/catalog.js    │
                 │  data only: providers/models │
                 └──────────────┬───────────────┘
                                │
       env / 0600 file ─────────┤
                                ▼
                 ┌──────────────────────────────┐
                 │  registry.js                 │
                 │  status · auth · adapters    │
                 │  discovery merge · usage     │
                 └───────┬───────────┬──────────┘
                         │           │
             ┌───────────▼───┐   ┌───▼─────────────┐
             │ routing.js    │   │ discovery/      │
             │ free-first    │   │ public catalogues│
             │ capability    │   │ UNVERIFIED only  │
             │ quota/health  │   └─────────────────┘
             └───────┬───────┘
                     │
             ┌───────▼──────────────┐
             │ brain/router.js      │
             │ circuit breakers     │
             │ fallback + pins      │
             └───────┬──────────────┘
                     │
        ┌────────────┴────────────┬──────────────┐
        ▼                         ▼              ▼
 OpenAI-compatible          native Gemini   legacy keyless
 (BlockRun, Kilo,           Cloudflare      (Pollinations,
 Groq, Merkium, ...)        Cohere          Duck.ai, Ollama)
```

The old keyless gateways remain as the floor. The registry adds key-required
free-tier providers only when their credential resolves, and adds discovered
providers only after a live verification. The router's static order remains a
fallback if task-aware selection cannot produce a chain.

## Provider status vocabulary

| Status | Meaning |
|---|---|
| `AVAILABLE` | The adapter exists and a recent check succeeded. |
| `TEMPORARILY UNAVAILABLE` | The adapter exists but the last check failed, or the provider is rate-limited/down. |
| `REQUIRES API KEY` | A valid credential is needed; no adapter is built without one. |
| `RESTRICTED` | Access requires identity verification, approval, or another restriction. |
| `UNVERIFIED` | Discovered from a third-party catalogue; never routed or auto-enabled. |
| `DISCONTINUED` | The service is no longer offered; retained for history and never routed. |

`free` is three-valued: `true`, `false`, or unknown (`null`). Unknown is not
free. With `routing.allowPaid = false` (the default), unknown-priced models are
not selected, and a paid model is never selected.

## Provider matrix

Quotas below are the documented values at the time of verification. Free
tiers change; always check the provider's current page. No provider here is
described as unlimited.

| Provider | Integration | Auth | Free? | Models and capabilities | Quota / limits | Last verified |
|---|---|---|---|---|---|---|
| **BlockRun** | OpenAI-compatible, keyless free set | none for free; x402/API key for paid | yes (9 free models) | Nemotron, Laguna, MiniMax, Step, Inkling; per-model tools/vision/reasoning; many free models have no tools | ~10 RPM, 100/hour per client (advertised) | live 2026-12-17: 124 rows, 9 free, free chat OK |
| **Kilo Code Gateway** | legacy keyless adapter, OpenRouter-compatible | anonymous for eligible `:free` models | yes (rotating) | 10 curated free models; tools/vision/reasoning on selected models; `kilo-auto/free` router | ~200 requests/hour per IP | live 2026-12-17: 469 rows; `upstage/solar-mini-4-5-free` and `kilo-auto/free` answered |
| **Pollinations** | legacy keyless adapter | anonymous | yes (one text model) | `openai-fast` / GPT-6 Luna; tools, no vision | ~1 request/30 s (2 RPM) anonymous | live 2026-12-17: `/models` OK; classic endpoint returned 503 at limit |
| **DuckDuckGo Duck.ai** | legacy keyless adapter (unofficial) | none | yes, unofficial | default chat model; no native tools | undocumented; unofficial | live 2026-12-17: handshake returned no `x-vqd-4` token |
| **Ollama** | legacy local adapter | none (local) | local hardware | any locally pulled model; text/tools depend on model | local CPU/GPU | structural; disabled by default |
| **LLM7** | legacy keyless adapter | anonymous bearer accepted by adapter | claimed; not verified | legacy model rotation (`gpt-oss:20b`, `codestral-latest`, …) | undocumented | live 2026-12-17: `/models` 200, anonymous chat 429 |
| **Groq** | OpenAI-compatible | `GROQ_API_KEY` | yes, per-model | GPT-OSS 120B/20B, Qwen; tools/reasoning; model-specific vision | e.g. 10 RPM, 100 RPD, 8K TPM, 200K TPD per model | structural; key required |
| **Google AI Studio (Gemini)** | native Gemini + OpenAI-compatible chat | `GEMINI_API_KEY` or `GOOGLE_API_KEY` | yes on many models | Gemini 2.5/2.0, Gemma; tools, structured, vision, embeddings | per-model RPM/RPD; free-tier data may improve Google products | structural; unauthenticated `/v1beta/models` returned 403 |
| **Cloudflare Workers AI** | native Cloudflare adapter | `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` | yes, daily Neurons | Llama, Qwen Coder, Llama Vision, BGE; model-specific tools/vision/embeddings | 10,000 Neurons/day, reset 00:00 UTC | structural; credentials required |
| **Cohere** | native Cohere adapter | `COHERE_API_KEY` or `CO_API_KEY` | trial key | Command A, Command A Vision, Command R/R+, Command R7B; tools/vision | 1,000 API calls/month, 20 RPM (trial) | structural; `/v1/models` returned 401 without a key |
| **Merkium** | OpenAI-compatible | `MERKIUM_API_KEY` | Charon/Neptune free models | Charon 1.2, Charon 1.2 RP, Neptune 1.1; tools/reasoning; paid Ceres/Proximus | 30 RPM per API key; free-key daily cap is not published in the catalogue | structural; endpoint returned 401 without a key |
| **Mixlayer** | OpenAI-compatible | `MIXLAYER_API_KEY` | `qwen/qwen3.5-4b-free` | Qwen 3.5 4B free; paid Qwen/GLM/DeepSeek; tools/vision/reasoning | free model needs a key but no prepaid credit; RPM/TPM per org | structural; endpoint returned 401 without a key |
| **Plugsky** | OpenAI-compatible | `PLUGSKY_API_KEY` | yes, email-verified free plan | `plugsky-micro`, `plugsky-lite` (vision); tools + json-mode reported | 100 requests/day, 50K tokens/day, 30 RPM, 1 concurrent, 32K input / 2K output | live 2026-12-17: `/models` 200, 2 free models; key required |
| **Z.ai** | OpenAI-compatible | `ZAI_API_KEY` | no verified permanent free tier | GLM-5.3, GLM-5.3-Flash, GLM-4.7; tools/reasoning/structured | paid; account balance | structural; `/models` 401 without a key |
| **ModelScope** | OpenAI-compatible | `MODELSCOPE_API_KEY` | account quota | DeepSeek/Qwen; tools/reasoning; model-specific | identity verification; account quota | live 2026-12-17: `/v1/models` 200 without a key; chat requires auth |
| **SiliconFlow** | OpenAI-compatible | `SILICONFLOW_API_KEY` | no free tier verified | DeepSeek/Qwen/GLM; tools/reasoning | paid credit; `.com` and `.cn` endpoints | structural; `/v1/models` 401 without a key |
| **OpenRouter** | OpenAI-compatible | `OPENROUTER_API_KEY` | optional `:free` models | provider-dependent; tools/vision/reasoning where offered | free-model limits and upstream policies | structural; optional, not in the default chain |
| **Logfare** | none | — | no | — | — | discontinued 2026-12-17; never routed |
| **Inpherio** | none verified | — | unknown | — | — | no official API endpoint found; UNVERIFIED |
| **Celaris Argo** | research repository | — | — | research models; not a hosted API | research-only | restricted; never routed |
| **MrFadiAi free-llm-gateway** | config-only | operator-defined | third-party | needs an operator base URL | operator-defined | UNVERIFIED; never auto-enabled |

### Provider-specific notes

- **BlockRun**: the free set is the nine rows with `billing_mode: free`. Paid
  rows use x402/USDC or an API key and are not selected by default. Free-tier
  upstream terms may allow prompt use; do not send secrets.
- **Kilo**: the free set rotates and several `:free` models are reasoning-only
  and return empty content when the output budget is small. The legacy adapter
  blacklists silent models and rotates. `kilo-auto/free` routes internally, so
  the model named in the response may differ from the requested alias.
- **Pollinations**: the anonymous tier is a single text model and is often at
  its shared limit. `openai` was rejected as an alias; the config pins
  `openai-fast`. A 503 means "temporarily unavailable", not "bad key".
- **Duck.ai**: unofficial and fragile. It is retained as the last keyless
  fallback but is marked temporarily unavailable until the handshake returns.
- **LLM7**: the adapter remains for compatibility, but no free tier was
  verified on 2026-12-17. It is not a reason to claim free access.
- **Gemini**: free-tier prompts may be used to improve Google products. Paid
  tier changes this. Per-model free quotas are not uniform.
- **Cloudflare**: Neurons are billing units, not tokens. The account id is as
  important as the token.
- **Cohere**: trial keys are free but monthly-capped; production keys are paid.
- **Merkium**: free models still require a key. The catalogue records the
  documented 30 RPM cap; check the provider page for the current daily cap
  before using it for long agent loops.
- **Mixlayer**: the free model is real, but free access still requires a key.
  Zero-data-retention claims apply to the provider's paid/enterprise terms;
  verify the current policy before sending sensitive data.
- **Plugsky**: live metadata advertises a 262K context and 8K output, while
  the free-plan page caps a request at 32K input / 2K output. The catalogue
  uses the documented free-plan cap.
- **Z.ai**: no permanent free GLM Flash offer was verified; the entry is paid
  and disabled by default.
- **ModelScope**: `/models` is public, but chat and real-name verification are
  required. It is `RESTRICTED`, not a keyless provider.
- **SiliconFlow**: `.com` and `.cn` both return 401 without a token. No free
  tier was verified.
- **OpenRouter**: optional, not in the default chain. `:free` models are
  subject to upstream rate limits and privacy policies.

### From the REPL or CLI

```
/providers --all          # table: status, auth, quota, model count
/provider groq            # detail: privacy, restrictions, models, last check
/provider enable groq     # attach immediately; disable removes it from the chain
/models --free --available --capability tools
buddy models --select --task vision
```

## Discovery subsystem

Discovery reads public catalogues; it does not scrape arbitrary websites and
it never sends credentials. Sources are declared in
`src/inference/discovery/sources.js`:

- `freeai-today` (JSON API)
- `awesome-free-ai`
- `free-llm-api-hub`
- `free-llm-api-deals`
- `free-llm-gateway` (including its gateway model catalogue)
- `awesome-free-llm-apis`
- `awesome-free-llm-apis-heydryft`
- `awesome-free-llm-apis-devanasolver`
- `free-llm-apis`
- `free-llm-api-provider`
- `free-llm-roster`
- `free-llm-list`

Every candidate is written as `UNVERIFIED`. Discovery records:

- new providers with a real `baseUrl` and OpenAI-compatible shape;
- new models for known providers;
- removed models (reported, never deleted automatically);
- changed base URLs, free/paid classification, free-tier text and quota text;
- conflicting claims from different sources (kept for human review);
- providers that disappeared from the source set (reported, not deleted).

`buddy discover --apply` adds new providers as `UNVERIFIED` with
`enabledByDefault: false`. It never overwrites a built-in provider, never
enables a provider, and never changes a credential. A discovered provider is
only routable after:

1. `buddy providers verify <id>` performs a live `/models` request and a tiny
   chat probe;
2. the probe succeeds and `markVerified` records the endpoint, docs URL,
   timestamp and latency;
3. the operator runs `buddy providers enable <id>`.

Third-party catalogues are leads, not truth. The live probe is the gate.

## Routing and quotas

`routing.mode = "auto"` is the default. Selection:

1. classifies the task (`coding`, `vision`, `reasoning`, `tools`, `general`);
2. filters to models that exist on an enabled gateway;
3. rejects paid or unknown-priced models unless `routing.allowPaid = true`;
4. rejects restricted/research-only providers unless
   `routing.allowRestricted = true`;
5. matches required capabilities (tools, vision, structured output);
6. checks context length and local usage/quota;
7. skips providers whose circuit breaker is open;
8. scores free, task fit, capability, context, priority and latency;
9. returns a chain; the existing `GatewayRouter` tries each with its circuit
   breaker and falls back.

Usage is tracked locally per provider (minute, hour, day, month, tokens,
last check, last success, last error). A 429 parks the provider until the
`Retry-After` window. A quota-exhausted provider is skipped for that turn and
the next candidate is tried. The router never retries an exhausted provider
just to burn the same 429.

Configuration:

```json
{
  "routing": {
    "mode": "auto",
    "allowPaid": false,
    "allowRestricted": false,
    "priorities": { "blockrun": 10, "kilo": 20 },
    "taskChains": { "coding": ["blockrun", "kilo"] }
  }
}
```

Environment overrides: `BUDDY_ROUTING=off`, `BUDDY_ALLOW_PAID=1`,
`BUDDY_ALLOW_RESTRICTED=1`, `BUDDY_DISABLE_PROVIDERS=groq,openrouter`,
`BUDDY_ENABLE_PROVIDERS=blockrun`. They are applied by `loadConfig()` before
the registry is built.

Provider overrides live under `providers.<id>` (`baseUrl`, `models`,
`apiKeyEnv`, `enabled`, `headers`, `ctxLimit`, `embeddingModel`). Do not put an
API key in this file.

## Credentials and privacy

- Environment variables are checked first: `GROQ_API_KEY`,
  `GEMINI_API_KEY`/`GOOGLE_API_KEY`, `CLOUDFLARE_API_TOKEN` +
  `CLOUDFLARE_ACCOUNT_ID`, `COHERE_API_KEY`/`CO_API_KEY`,
  `MERKIUM_API_KEY`, `MIXLAYER_API_KEY`, `PLUGSKY_API_KEY`, `ZAI_API_KEY`,
  `MODELSCOPE_API_KEY`, `SILICONFLOW_API_KEY`, `OPENROUTER_API_KEY`.
- Otherwise `buddy providers key <id> --stdin` writes
  `.buddy/inference/secrets.json` with mode `0600`; `.buddy/` is gitignored.
- Credentials are never written to `buddy.config.json`, never logged, and
  never included in `providers --json`, `providers show`, discovery reports or
  error messages.
- Discovery sends no credentials and accepts only HTTPS public hosts. It
  rejects loopback, private, link-local and `.internal`/`.local` targets, and
  re-checks the final URL after a redirect.
- Free tiers are not private by default. Gemini's free tier may use content to
  improve products; other providers have their own terms. Do not send
  proprietary source, secrets or personal data to a free model without
  checking the provider's current policy.
- This project does not bypass paywalls, rate limits, region blocks or
  identity checks. A provider that requires a key or verification is listed as
  such and is not used until the operator supplies the credential.

## Verification record

Live checks performed on 2026-12-17:

| Endpoint | Result |
|---|---|
| `https://blockrun.ai/api/v1/models` | 200, 124 rows, 9 free; free chat completed without a key |
| `https://api.kilo.ai/api/openrouter/models` | 200, 469 rows; `upstage/solar-mini-4-5-free` and `kilo-auto/free` answered anonymously |
| `https://api.plugsky.com/v1/models` | 200, 2 free models; tools/json-mode reported |
| `https://text.pollinations.ai/models` | 200, one anonymous model; `/openai` returned 503 at the shared limit |
| `https://api.llm7.io/v1/models` | 200, 92 rows; anonymous chat returned 429 |
| `https://api-inference.modelscope.cn/v1/models` | 200; chat requires auth |
| `https://api.cohere.com/v1/models` | 401 without a key |
| `https://api.siliconflow.com/v1/models` | 401 without a key |
| `https://api.z.ai/api/paas/v4/models` | 401 without a key |
| `https://api.groq.com/openai/v1/models` | 401 without a key |
| `https://generativelanguage.googleapis.com/v1beta/models` | 403 without a key |
| `https://chat.merkium.nl/api/v1/models` | 401 without a key |
| `https://mixlayer.ai/v1/models` | 401 without a key |
| Duck.ai handshake | no `x-vqd-4` token; marked temporarily unavailable |
| `logfare.ai` | discontinued; never routed |

Structural checks (adapter + request shape, no live completion because no
credential was available): Groq, Gemini, Cloudflare, Cohere, Merkium,
Mixlayer, Z.ai, SiliconFlow, OpenRouter. Plugsky and ModelScope had public
model-list checks but need a key for chat. Inpherio has no official API
endpoint and remains `UNVERIFIED`; Argo is research-only and `RESTRICTED`.

## Adding a provider

1. Add a data-only entry to `src/inference/catalog.js` (endpoint, auth env
   keys, free tier, quota, per-model capabilities, privacy, docs).
2. Use the generic OpenAI-compatible adapter unless the provider has a
   distinct wire format; then add a small native adapter.
3. Add the id to `gatewayOrder` only if it should lead; key-required providers
   join automatically when their credential is present.
4. Add a parser only if a new discovery source is needed; keep it GET-only.
5. Add tests for status, capability filtering, free/paid classification and
   credential redaction.
6. Live-probe the endpoint before claiming it works. If no credential is
   available, say "structural" rather than "verified".
