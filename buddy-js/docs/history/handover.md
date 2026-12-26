# Engineer Buddy — Handover

**Current status:** Phase 0 baseline and initial inventory are recorded. Phase 1 (capability registry and policy foundation) is **in progress, not complete**. Some Phase 2 stream and TUI groundwork exists, but Phase 2 has not met its acceptance criteria. Phase 3 has an existing checkpoint mechanism and a resume fix; it is not a durable workflow engine. Phases 4–13 are roadmap targets with existing partial components, not completed phases.

**Working agreement:** complete the current phase as a whole, produce an honest phase report, and wait for the user’s go-ahead before starting the next phase. Do not represent partial work as completed. The user asked for the original Engineer Buddy TUI, readable results and real streaming; do not replace it with OpenHands’ UI or imply simulations are live runs. Scope excludes Android and all JEXI identity/components.

## Current implementation

- `docs/phase-1-report.md` is the current, explicitly incomplete Phase 1 report and acceptance-gap checklist. `docs/capability-inventory.md`, `docs/capability-baseline.json` and `docs/adr-001-runtime-boundaries.md` record Phase 0 evidence and architecture.
- `src/capabilities/` contains the curated metadata registry, opt-in local discovery and source inspection, bounded snapshot/storage support, narrow supervisor skill/MCP and SDK-action policy checks, file confirmation filtering, planner/reviewer gateway and disclosure budgets, and bounded decision summaries. `docs/capability-registry.md` and `docs/supervisor-capability-policy.md` document exact scope and limitations. Registry discovery is never authorization.
- `src/agent/chat.js` has an opt-in per-turn direct tool-name gate; one-shot CLI `--strict-tools` can use it with repeatable `--grant-tool`. This mode suppresses hooks and MCP startup and refuses task delegation, but a granted tool can still perform nested effects; it is not an OS or network sandbox.
- `src/events/supervisor-stream.js` emits an opt-in, versioned, metadata-only in-memory supervisor stream alongside the unchanged legacy callback. `src/events/bounded-subscriber.js` provides optional bounded asynchronous delivery. The original TUI shows typed approval outcomes while retaining existing detailed rendering. See `docs/supervisor-event-stream.md`. No durable replay or audit guarantee exists.
- `src/agent/supervisor.js`, `src/agent/supervised-run.js`, and `src/agent/supervisor-store.js` implement supervision and optional checkpointing. Resume skips already approved tickets and reruns final verification. Checkpoints do not guarantee idempotent external effects or provide a workflow ledger.
- `src/workers/isolated-openhands.js`, `staged-workspace.js`, `model-egress.js` and `isolated-verify.js` are experimental Linux namespace/staged worker components. One changed UTF-8 file per promotion; approval and offline verification remain required. Shared host kernel, lack of aggregate cgroups, filesystem races, runtime trust and model-provider egress remain important gaps. Do not deploy for hostile tenants or as an audited security boundary.
- The legacy OpenHands headless adapter auto-approves and is not sandboxed. The local SDK adapter requires action confirmation but also runs without an OS sandbox. SDK/runtime versions and dependencies must be freshly checked; earlier SDK 1.21.0 DockerWorkspace was associated with a reported security issue and must not be deployed as a remote sandbox.

## Validation and current caveats

The latest full suite run recorded **1,718 tests: 1,711 passed, 0 failed, 7 skipped**. Skipped environment-dependent tests include Linux namespace, SQLite and Playwright cases; do not report them as passed. Verify the current environment and rerun `npm test`; test fixtures, including fake SDK bridges, are simulations, not live-provider or sandbox evidence. A previous real disposable-fixture supervisor task used the original TUI, automatically approved test actions, and produced a one-file result; do not generalize it into production or security proof.

Relevant targeted tests include `test/capability-registry.test.js`, `test/capability-local-discovery.test.js`, `test/supervisor-policy.test.js`, `test/sdk-action-policy.test.js`, `test/sdk-file-scope.test.js`, `test/supervisor-provider-policy.test.js`, `test/supervisor-disclosure-budget.test.js`, `test/strict-one-shot-tools.test.js`, `test/supervisor-stream.test.js`, `test/supervisor-store.test.js` and `test/supervisor-ui.test.js`.

Continue Phase 1 by addressing the remaining items in `docs/phase-1-report.md`, especially comprehensive inventory and genuine enforcement for workspace/command/network/data/provider/external effects. The current action and path filters do not enforce OS boundaries; selected skill/MCP policy is limited to SDK-local; provider and disclosure budgets apply only to supervisor planner/reviewer calls; decision summaries are bounded and in-memory. Do not add insecure general claims to close the checklist. Keep provider choices and optional no-paid-API paths; no fabricated model capabilities, reasoning or benchmarks.

## Repository and credentials

Repository: `https://github.com/lewiseinstein15-Tech/engineer-buddy.git`, branch `main`. The previous published baseline was `a2d8707a6920abc8a7d233c34b8ee1194de34ba9`; later work includes capability and recovery commits. Consult Git history for exact current commit. Some workspace environments strip executable mode bits from tracked files; distinguish mode-only noise from actual intended content changes before staging. Credentials must not be written into this file, the repository, logs or Git configuration. Any token exposed in conversation should be revoked after use.

## Complete approved non-Android build plan

The following is the complete repository roadmap (`docs/agentic-build-plan.md`) at handover time. Its statuses are targets, not claims of completion.

---

# Engineer Buddy: Linux/Desktop Agentic Capability Build Plan

**Status:** Proposed roadmap, not an assertion that these capabilities are implemented.  
**Scope:** The full attached capability radar as it applies to Engineer Buddy on Linux and desktop, including local, cloud, multimodal and distributed work. Android-specific work is excluded.  
**Starting point:** `/home/user/engineer-buddy`, including the existing original Buddy TUI, providers and OpenHands supervisor.  
**Planning rule:** Build and verify incrementally; discovery does not automatically authorize implementation or activation.

## 1. Goal and boundaries

Build Engineer Buddy into a model-agnostic desktop agent platform that can understand a request, plan work, delegate to appropriately scoped workers, stream truthful progress, obtain permission for consequential actions, verify outcomes, recover from failure, and explain what happened. Maintain a research radar that evaluates useful capabilities against this codebase before adopting them.

### Non-negotiable constraints

- Preserve the original Buddy TUI, existing provider choices and a usable path that does not require a paid API. New optional integrations must not become mandatory dependencies without justification.
- Preserve the distinction between a model's internals and application-level planning, review or loops. Do not claim to implement a model's Loop Transformer, hidden reasoning or KV cache unless the underlying model/runtime actually provides it.
- Show real events and provider-authorized reasoning summaries only; never invent tool execution, progress, model capabilities, measurements or success.
- Treat task text, repository files, web pages, model outputs, tool results, skills and MCP servers as untrusted. Require explicit authorization for dangerous actions, external connections and data disclosure.
- Use feature flags, bounded budgets, tests, documentation, versioning, migration and rollback. Prefer existing modules over duplicate frameworks.
- No unattended write-capable CI or multi-tenant deployment until their separate security gates pass. The existing experimental sandbox is not a production security boundary.

## 2. Current baseline and gaps

The repo already contains provider routing, tool and permission infrastructure, skills, MCP support, subagents, checkpointing, event logging, a TUI and an OpenHands supervisor. These are **starting points**, not evidence that every radar requirement is complete.

- The supervisor plans and reviews tickets, streams TUI activity, and can use the SDK with action approvals. Optional state and resume exist with documented limitations.
- The experimental Linux namespace worker uses a copied workspace, a scoped provider proxy, approval before promotion, and offline verification. Promotion is currently limited to one changed text file per ticket; it is not independently audited or appropriate for hostile multi-tenant use.
- Existing JSONL event logging is bounded and best-effort; it is not yet a guaranteed durable, ordered, replayable run ledger.
- Provider routing and optional refinement exist, but model capabilities and quality are not comprehensively verified or benchmarked. Local-provider availability and modalities vary.
- Existing tools with names such as browser, computer, voice or cloud must be inspected and tested before claiming that they provide a particular end-to-end feature.
- Existing production-readiness documentation identifies limitations in shell safety, hosted isolation, network controls and unattended CI. These remain release blockers until independently addressed.

**First implementation task:** inventory existing code, configs, tests and dependencies against this plan. Label each item `implemented and tested`, `partial`, `experimental`, `unverified`, `missing` or `deferred`; cite the actual module and test for every non-missing claim.

## 3. Architecture target

```text
User / original Buddy TUI / optional external UI
      │
      ├── typed run + activity stream, approvals, cancellation
      ▼
Run coordinator ── policy & capability registry ── durable run/event store
      │                         │                         │
      ├── planner / workflow    ├── provider capability  ├── checkpoints
      ├── supervisor / agents   ├── skills + MCP         ├── replay / audit
      └── worker scheduler      └── authorized tools     └── recovery
                │
       isolated execution boundary
       (worker + verification; scoped access)
                │
       evidence → acceptance-specific checks → independent review
                │
       user-visible final outcome and limitations
```

The diagram is a target, not a claim that the current repository already has all these boundaries.

## 4. Phased build

Phases are dependency-ordered, but independent research and test design can run in parallel. Later phases may be delivered behind disabled flags before an earlier phase is fully mature; they must not bypass its safety gates. Scope can be split into smaller PRs. No calendar estimates are implied.

### Phase 0 — Baseline, architecture and evaluation harness

**Build**
1. Map the entire non-Android radar to existing code and identify overlaps, missing behavior, supported platforms and assumptions.
2. Create an architecture decision record for the execution model, trust boundaries, compatibility policy and optional dependencies.
3. Define a repeatable baseline evaluation set: unit/integration fixtures, real coding tasks, failure/recovery scenarios, approval cases, streaming traces and adversarial inputs.
4. Record environment, model/version, provider, commands, test data, run count, latency, token/cost data when actually available, and known limitations. Separate deterministic simulations from live experiments.
5. Establish supported Node/Linux versions and a free/local-provider test path.

**Done when:** capability inventory links to actual code and tests; baseline suite runs reproducibly; unknown/unavailable capabilities are marked honestly; no fabricated benchmark or release-status claim appears.

### Phase 1 — Capability registry and policy foundation

**Build**
1. Add a versioned registry for tools, skills, MCP servers, workers, providers, models and future extensions. Record identity, source, version, entrypoint, schemas, permissions, environment, trust, provenance, compatibility, tests, health, flags and rollback target.
2. Distinguish discovered, installed, configured, authorized, healthy and actually usable states. A registry entry alone never grants execution.
3. Define least-privilege policy: per-run grants for workspace, commands, network, data, providers, skills, MCP and external effects; approval requirements and deny-by-default behavior for unsupported capability paths.
4. Add a TUI/CLI inspection surface and an audit-friendly policy decision record. Use existing permission and MCP code where possible.
5. Define schema migrations, bounded storage, redaction and clear error behavior.

**Done when:** capabilities cannot execute solely because they are discoverable; explicit authorization and denial are tested; unknown/incompatible entries are rejected; existing provider/tool behavior and permissions do not regress.

### Phase 2 — Typed streaming, narration and original TUI

**Build**
1. Define a versioned event envelope: run/parent/agent IDs, event ID, sequence, timestamp, type, source/provider metadata, payload and redaction classification. Preserve provider-native information when safe and supported.
2. Normalize run, step, message, tool, worker, subagent, approval, checkpoint, warning, error, cancellation and final-result events. Keep assistant text, activity narration and provider-authorized reasoning summaries separate.
3. Handle incomplete tool arguments safely: assemble and validate completed JSON before authorization/execution; never execute partial or malformed arguments.
4. Connect supervisor, ordinary chat and subagent activity to the original TUI. Add readable task tree, attributed tool activity, approvals, errors, retry/cancel, and a final result separate from progress. Show percentages or time estimates only when measurable.
5. Add bounded queues/backpressure, explicit terminal events and privacy-aware logging. Define persistence/replay semantics with Phase 3; retain a compatibility adapter for current event consumers.
6. Add accessible keyboard navigation and readable low-motion/no-color output; add optional provider summary display only where the API explicitly permits it.

**Done when:** a real run displays attributed events in order with truthful states; cancellation and failure produce terminal events; malformed tool streams cannot execute; sensitive content is redacted; unavailable reasoning is not faked; snapshot/replay and UI tests cover reconnect and interruption.

### Phase 3 — Durable runs, workflows and safe recovery

**Build**
1. Introduce versioned run/ticket/attempt/checkpoint records with dependency ordering, durable transitions and bounded history; migrate or explicitly distinguish existing checkpoints and event logs.
2. Implement single-writer/lease semantics, atomic persistence with documented durability, idempotent transitions, interruption handling and crash recovery. Do not blindly repeat unknown external side effects.
3. Add resumable dependency DAGs, conditional branches, bounded loops, retry/backoff, pause/cancel, human-approval nodes and finalization; add scheduler/timeouts and dead-letter or manual-recovery states where appropriate.
4. Implement replay/reconnect from event IDs and snapshots with ordering, deduplication and retention rules. Make missing or corrupt data visible.
5. Provide per-run turn, time, token, cost (where pricing is known), concurrency and retry budgets; never imply unknown cost is zero.

**Done when:** restart/crash tests cover each state transition, lock and interrupted approval; duplicate side effects are prevented or marked for manual decision; resumed runs check workspace and policy compatibility; logs cannot silently turn failed/incomplete runs into successful ones.

### Phase 4 — Worker isolation, execution and promotion

**Build**
1. Threat-model the current namespace worker and model proxy; test boundary assumptions, inherited descriptors, runtime mounts, process cleanup, proxy abuse, network paths, filesystem races and secrets exposure. Independent review is a release gate.
2. Design a hardened ephemeral worker backend (container/VM or equivalent) with explicit workspace inputs, restricted egress, credential separation, pinned runtime artifacts, per-job identity and CPU/memory/process/disk/time limits. Validate the actual target runtime rather than silently falling back to local execution.
3. Replace the one-file promotion restriction with an operator-reviewed, bounded multi-file change set supporting safe create/edit/delete and modes; reject symlinks, protected paths, conflicts, unsupported binary changes and ambiguous approvals. Apply transactionally where supported and document residual race/recovery behavior.
4. Isolate worker actions **and** verifier execution. Support cancellation, timeouts, process-tree cleanup, quotas, staged artifacts, explicit promotion and safe rollback/recovery.
5. Add worker lifecycle, pool/queue interfaces, health/heartbeats, leasing, concurrency limits and backpressure. Do not let a worker escape its granted capability set via an unrestricted shell or inherited secret.
6. Keep local and legacy modes clearly labeled; require explicit unsafe opt-in and never treat them as isolated.

**Done when:** real runtime tests demonstrate scoped file, secret and network boundaries; adversarial tests cover escapes and proxy misuse; denial causes no promotion; multi-file failure cannot be reported as success; resource exhaustion, cancellation, cleanup and host conflicts are tested. Multi-tenant use additionally requires independent security assessment and the hosted gate in Phase 13.

### Phase 5 — Evidence-based verification and accountable results

**Build**
1. Extend ticket contracts to include concrete acceptance criteria and operator-approved or independently selected checks; distinguish deterministic tests, observations, model reviews and manual checks.
2. Run acceptance-specific checks in the authorized environment, then final regression verification. Record command, environment, exit status, bounded output, artifacts, timestamps and limitations; separate executed evidence from model statements.
3. Give reviewers bounded diff, relevant files, criteria and actual evidence; require traceable citations and fail closed on insufficient evidence. Model review supplements, not replaces, tests or human approval.
4. Support partial success, blocked dependencies, retries and repair with bounded budgets. Preserve original failure evidence across retries and show an honest final summary.
5. Add task-specific checks for coding, browser/desktop and multimodal workflows as those adapters become available.

**Done when:** a task with passing generic tests but an unmet acceptance criterion is not marked complete; missing tools/tests are shown as unverified; evidence is reproducible and secret-aware; final results identify which checks ran and which did not.

### Phase 6 — Agents, subagents and workflow orchestration

**Build**
1. Define agent lifecycle, roles, parent/child IDs, scoped contexts, delegation contracts, attribution, budgets and result schemas.
2. Extend supervisor/worker flows with dependency-aware scheduling, bounded parallelism, per-worker permissions, isolated workspaces where required, handoffs, conflict detection, cancellation and supervisor monitoring.
3. Add optional planner/executor/reviewer, manager/worker, specialized teams and shared-state patterns only where measured benefits justify complexity. Debate/consensus and nested delegation stay opt-in and bounded.
4. Design merge/conflict and final synthesis policies; preserve evidence and ownership of each contribution. Stream per-agent activity in the TUI.
5. Support controlled workflow templates and event-driven triggers on top of the durable engine, not unrestricted model-generated execution.

**Done when:** concurrent workers cannot overwrite each other's changes silently; independent failure and cancellation propagate correctly; permissions/budgets cannot expand through delegation; real and mocked multi-step tasks show correct attribution and recovery.

### Phase 7 — Skills, MCP, extensions and tool runtime

**Build**
1. Inventory current skill and MCP implementations; implement explicit per-task selection, version/provenance, compatibility, validation, scoped permissions and safe lifecycle. Server startup itself needs authorization.
2. Verify current MCP specifications and terminology from primary sources before implementing transports, capability negotiation, resource/prompt support, auth, cancellation and compatibility.
3. Introduce extension manifests and a controlled installation/update/removal path with trust, integrity, dependency review, isolation, rollback and an allowlist-based API. Avoid arbitrary hot-loading into the trusted supervisor.
4. Standardize tool schemas, authorization, risk classes, validation, timeout, cancellation, rate limits, error normalization, idempotency and output sanitization. Tool metadata or model claims are not a security policy.
5. Add discovery/search and progressive disclosure without granting permission; include tool and skill testing, conflict resolution and audit trails.

**Done when:** unauthorized skills/servers/plugins never start; incompatible manifests and malformed tool calls fail safely; untrusted server/tool output cannot become an instruction or hidden approval; lifecycle, version migration and rollback tests pass.

### Phase 8 — Context, memory and knowledge

**Build**
1. Specify working/session/project/user memory and isolation between agents, tasks and trust scopes. Keep memory opt-in and policy-controlled.
2. Add context selection, budgeting, handoff, compaction and reconstruction with provenance and freshness, using real provider token accounting when available and labeled estimates otherwise.
3. Add structured memory and retrieval where useful: lexical first, optional vector/graph/hybrid indexes only with justified dependencies; track citations, source versions, conflicts and permissions.
4. Add consolidation, expiration, deduplication, export, deletion, encryption choices and sensitive-data controls; memory-derived content remains untrusted.
5. Evaluate retrieval quality, stale/conflicting memory, prompt injection and deletion semantics against a baseline.

**Done when:** a user can inspect/delete scoped memory; a new task cannot read another scope without authorization; retrieved claims can be traced to sources; compaction and resume do not silently lose critical constraints.

### Phase 9 — Provider routing, inference and model intelligence

**Build**
1. Expand provider/model capability profiles: model and API version, context, actual tool and modality support, streaming, reasoning-summary permissions, health, rate limits, privacy and cost. Verify advertised features against official documentation and live probes when authorized.
2. Route by capability, permissions, budget, health and task requirements; support explicit user pins, fallback, local/cloud selection and honest unavailability. Preserve existing gateways.
3. Add optional specialized planner/executor/verifier roles, bounded reflection/repair and model ensembles only when evaluation shows value. Model confidence remains uncalibrated unless separately measured.
4. Evaluate local inference runtimes and provider features such as prompt caching, quantization, batching or speculative decoding through real supported APIs. Track local/cloud resource, latency and privacy tradeoffs.
5. Research recurrent depth, loop transforms, adaptive computation, context compression and KV-cache efficiency as distinct mechanisms. Integrate supported model/runtime features only; application-level orchestration must not be described as model weights, hidden-state refinement or a model KV cache.
6. Add governed model-version pinning, deprecation handling, benchmark records and opt-in provider-authorized summaries.

**Done when:** unsupported modality/tool paths fail honestly; tests cover outages, quotas and fallback; routing decisions are inspectable; live claims carry provider/model/version and evidence; no model-internal capability is simulated or misrepresented.

### Phase 10 — Linux/desktop and browser interaction

**Build**
1. Inspect existing browser/computer/desktop tools and verify supported X11/Wayland environments, permissions and dependencies; do not assume equal platform support.
2. Build an authorized observe → plan → approve → act → verify loop using screenshots, accessibility trees or browser semantics where available. Prefer semantic actions over coordinates where reliable.
3. Add window/app discovery, keyboard/mouse, clipboard, browser navigation/forms, files, terminal and IDE integration with explicit scopes, confirmation for consequential actions, timeouts and auditable action records.
4. Support screenshot or state comparison, error recovery, restricted domains and sensitive-input redaction. Treat page content and UI text as untrusted.
5. Add disposable desktop/browser test environments, permission UX, accessibility and clear behavior on unsupported display servers.

**Done when:** real UI tasks are tested with observable results; denied actions do not occur; unsupported desktop APIs fail clearly; screenshots and recordings are only taken with consent and handled under the configured data policy.

### Phase 11 — Multimodal and real-time interaction

**Build**
1. Inventory actual provider and local-runtime support for image, document/PDF, OCR, audio input/output, speech, video and related formats. Enforce size, format, source and data-disclosure limits.
2. Add image/document understanding and inspection with explicit provider capability checks; preserve image provenance and distinguish extraction from model inference.
3. Add optional speech recognition and spoken output, streaming chunks/transcripts, playback interruption and speaker/session metadata only where underlying services support them. Do not imply a speech engine can sing or process live audio unless verified.
4. Add video/frame ingestion, timestamps, summaries and synchronization only after installing and validating an appropriate decoder/runtime. No video support claim from image-only code.
5. Extend the event model and TUI/media adapters with modality events, ordering, privacy controls, cancellation and explicit unsupported/error states. Local vs cloud data flow must be visible.

**Done when:** each modality has a real end-to-end test on a supported adapter, plus no-capability/error/consent tests; outputs and limitations are visible; no synthetic audio, video, vision or progress is represented as an actual result.

### Phase 12 — Protocols, remote workers and distributed systems

**Build**
1. Research MCP and emerging agent/UI/commerce protocols individually using official specifications; document scope, versions, security, overlapping features, maturity and license before choosing integrations.
2. Define authenticated agent/service identity, capability discovery, task contracts, delegated scopes, secure transport, cancellation, result provenance and trust/revocation.
3. Add optional remote Linux/desktop/cloud worker adapters behind policy controls; separate trusted coordinator, execution boundary and credentials. Avoid transferring secrets or wider contexts by default.
4. Support leased jobs, durable queues, deduplication, backpressure, network interruptions, recovery, audit and explicit offline/conflict behavior. Cross-device work means trusted desktop/server peers; no mobile-specific implementation is assumed.
5. Add interoperability contract tests and compatibility matrices; avoid implementing every protocol merely to claim support.

**Done when:** a revoked/untrusted peer cannot execute tasks; replayed messages and duplicate leases are handled; each remote action has accountable identity, scopes and provenance; network loss and recovery are tested against real test peers.

### Phase 13 — Observability, research radar and governed improvement

**Build**
1. Add privacy-aware run metrics and traces: latency, time to first event, tool/worker outcomes, retries, interventions, token/cost when available, stream loss, quotas and resource use. Logging failures must be visible where audit durability is required.
2. Maintain the capability registry and a research radar: discover → verify primary source → classify → compare existing code → assess license/security/cost → prototype → benchmark → integrate, watch or reject. Track source date, version and local results.
3. Produce a concise weekly digest only when a scheduler is explicitly configured; no claim that background monitoring exists otherwise. Surface urgent verified security advisories without spamming.
4. Support governed improvement proposals for prompts, workflows, routing and skills: isolated evaluation, reproducible baseline, human approval, feature flags, staged rollout and rollback. No autonomous self-modification of privileged code or policies.
5. Keep benchmarking results separated into vendor claims, independent results, simulations and locally measured results; include sampling, failure rates and confidence limits when appropriate.

**Done when:** users can trace a run and explain decisions without collecting secrets by default; every adopted research item has provenance and an evaluation; proposed self-improvements cannot deploy themselves; dashboards do not invent progress or quality.

## 5. Cross-cutting release gates

### Safety and privacy
- Threat model and review each feature's actual trust boundaries; protect control channels, secrets, mounts, egress, uploads, logs and approval UIs.
- Test malicious repositories, prompt injection, hostile MCP/tool output, symlink and path races, SSRF/DNS rebinding, rogue workers, resource exhaustion, cancellation and crash recovery.
- Enforce explicit consent for cloud data transfer, desktop control, external communications and irreversible operations. Provide data retention/export/deletion rules.
- No sandbox is declared secure solely because a happy-path test passes. Pin, patch and independently review runtimes and dependencies.

### Quality and compatibility
- Unit, integration, replay, fault-injection, end-to-end and real-provider tests are identified separately. Live tests are opt-in, bounded and disclose cost/network requirements.
- Run the complete suite on supported Node/Linux combinations and test optional dependencies separately. A skipped test remains a skip, not a pass.
- Maintain CLI/TUI compatibility and migrations. New capabilities are off by default until their gate passes, and each has a rollback path.
- Measure user-visible task completion and acceptance criteria, not just token counts or model self-assessment.

### Unattended CI and hosted deployment
- Keep existing unsafe write-capable automation disabled until immutable dependencies, least-privilege short-lived credentials, isolated untrusted execution, manual approval, branch protection and real adversarial workflow tests are complete.
- Hosted/multi-tenant operation additionally needs authenticated tenant APIs, isolated ephemeral execution, dedicated identities and secret stores, outbound network controls, complete quotas, audit/retention, monitoring, backups, incident response and independent penetration testing. This plan does not assert those controls exist today.

## 6. Milestones and initial ticket order

| Milestone | Delivers | Requires |
|---|---|---|
| M0: Evidence baseline | Inventory, architecture, reproducible tests | Existing repo |
| M1: Trustworthy runtime | Registry, policy, typed events and TUI | M0 |
| M2: Recoverable supervisor | Durable workflow, replay and recovery | M1 |
| M3: Safe delegated work | Hardened isolated worker, promotion and verification | M1–M2, security review |
| M4: Extensible agent platform | Subagents, skills, MCP, tool governance | M1–M3 |
| M5: Intelligent desktop | Context, routing, desktop/browser and multimodal adapters | Relevant M1–M4 gates |
| M6: Connected, measurable ecosystem | Remote workers, interop, observability, research and governed improvement | Earlier safety/durability gates |

**First build sequence:**
1. Produce the verified repository capability inventory and baseline test matrix.
2. Define the registry and typed event contracts with migration/compatibility tests.
3. Connect existing TUI supervisor and tool events to the event contract; preserve current behavior.
4. Make run state and event replay durable with interruption and recovery tests.
5. Threat-model and harden isolated execution, then implement reviewed multi-file promotion and per-ticket evidence checks.
6. Add scoped skill/MCP and subagent orchestration only after the necessary worker and policy boundaries exist.

## 7. Decision rules for scope and research

- **Integrate:** verified need, compatible license, supported interface, passing safety/evaluation gates and a maintainer/rollback plan.
- **Prototype:** promising but uncertain value or incomplete evidence; isolated and disabled by default.
- **Watch:** credible but immature, unavailable, duplicative or too expensive to validate now.
- **Reject:** unacceptable risk, incompatible license, fabricated/unsupported capability or no material benefit.

For each candidate record: primary source and date; provider/version; actual availability; claimed vs independently observed behavior; overlap with Buddy; platform/dependencies/license; privacy/security; reproducible experiment and cost; decision and revisit date. Scores can assist prioritization but do not replace engineering judgment.

## 8. Definition of done for the overall build

This is a long-term roadmap, not a single all-or-nothing release. A capability is done only when its implementation, permissions, configuration, docs, tests, observed behavior and limitations agree. A milestone is complete when its dependencies and release gates pass, including real end-to-end demonstrations where relevant. Deferred or unavailable features remain visible as such; passing one milestone does not certify the whole system for production.
