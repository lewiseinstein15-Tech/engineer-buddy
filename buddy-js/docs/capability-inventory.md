# Engineer Buddy capability inventory — Phase 0

**Scope:** Linux/desktop and shared agent capabilities from `docs/agentic-build-plan.md`; Android-specific capabilities are outside this inventory.  
**Baseline:** commit `a2d8707a6920abc8a7d233c34b8ee1194de34ba9` plus the uncommitted Phase 0 artifacts described below. The recorded baseline predates the initial Phase 1 registry increment. Assessment is based on repository inspection and the local automated test run in `docs/capability-baseline.json`, not a security audit or a comprehensive live-provider survey.

## How to interpret this inventory

- **Partial:** code and tests exist for a subset, not the whole radar category. The evidence links establish what to inspect; they do not mean every feature in that file was exercised live.
- **Experimental:** explicitly experimental behavior with documented operational restrictions.
- **Unverified:** a component or behavior exists but its end-to-end availability, compatibility, completeness or security was not verified in this environment.
- **Not established:** this inspection did not establish an implementation. This is not proof that no code anywhere in the repository is related.

None of these labels certifies production security, full protocol compliance, live model quality or hosted multi-user readiness. This is a first-pass inventory, not an exhaustive line-by-line audit. Re-evaluate labels after targeted tests, source changes or provider/version changes.

## Baseline facts

- `npm test` on Linux x64 with Node v20.20.2: **1,659 tests; 1,652 passed; 0 failed; 7 skipped**. The source was content-dirty because these Phase 0 files were present; the recorded commit by itself does not include them.
- Three isolated worker/verifier tests skipped because the Bubblewrap preflight was not usable here; three SQLite integration tests require Node 22.5+; one live browser test skipped because the global Playwright driver was absent. See the machine-readable record for exact test names.
- `bwrap`, Docker, `ffmpeg` and `ffprobe` were not present in this run. An executable's presence or absence does not establish kernel support or security. A previous run in a different transient environment exercised Bubblewrap; that is not evidence that it ran in this baseline.
- The test harness in `scripts/capability-baseline.mjs` did not perform a live model probe or security audit. Some existing tests use local HTTP fixtures and machine probes; no general claim is made that all tests are pure simulations.
- The `capturedAt` timestamp in the JSON is read from the sandbox system clock in UTC, not independently verified time.

## Radar mapping

| Area | Status | Code / representative tests | Observed subset and next gap |
|---|---|---|---|
| 1. Architectures and orchestration | Partial | `src/agent/supervisor.js`, `src/agent/orchestrator.js`; `test/supervisor.test.js`, `test/orchestrator.test.js` | Bounded supervisor, tickets, dependency checks and retries exist. No claim of fully general hierarchical, swarm or distributed orchestration. |
| 2. Subagents | Partial | `src/agent/subagents.js`, `src/tools/task.js`; `test/subagents.test.js` | Personas, tool allowlists, budgets and bounded batches exist. Nested/federated delegation and independent worker isolation need further work. |
| 3. Plans/workflows | Partial | `src/agent/orchestrator.js`, `src/agent/supervisor.js`; `test/orchestrator.test.js`, `test/supervisor.test.js` | Dependency-ordered plans and retries are present; a general durable, versioned workflow engine and side-effect-safe replay are not established. |
| 4. Loops/transforms | Partial | `src/agent/refinement.js`, `src/agent/orchestrator.js`; `test/refinement.test.js`, `test/orchestrator.test.js` | Bounded application-level review/repair and orchestration exist. No claim of changing model architecture, hidden states or weights. |
| 5. Skills | Partial | `src/skills/loader.js`, `src/tools/skill.js`; `test/skillsv2.test.js`, `test/supervisor-capabilities.test.js` | Skill discovery and selection infrastructure exist. Trusted distribution, signatures, isolated execution and enforcement across all adapters need work. |
| 6. MCP | Partial | `src/tools/mcp.js`, `src/mcphttp.js`; `test/mcp.test.js`, `test/mcpserver.test.js` | Local configuration, client/bridge and tests exist. Code declares protocol version `2024-11-05`; present-day spec compatibility, all features and security have not been verified. Isolated SDK mode currently refuses capability selection. |
| 7. Plugins/extensions | Partial | `src/plugins.js`, `src/tools/usertools.js`; `test/usertools.test.js` | Extension-related code exists; complete signing, isolation, lifecycle and supply-chain guarantees were not established in this inspection. |
| 8. Tool runtime | Partial | `src/tools/schema.js`, `src/permissions.js`, `src/tools/local.js`; `test/permissions.test.js`, `test/local-tools.test.js`, `test/toolcap.test.js` | Tool schemas, approvals and bounds exist in parts of the runtime. Uniform policy, partial-argument lifecycle and robust isolation across all paths need review. |
| 9. Workers/jobs | Experimental | `src/workers/isolated-openhands.js`, `src/workers/isolated-verify.js`, `src/tools/background.js`; `test/isolated-openhands.test.js`, `test/background.test.js` | Namespace worker and background-job infrastructure exist. Isolation tests were skipped in this baseline; one-file promotion, shared kernel and lack of cgroup quotas limit use. |
| 10. Hooks/events/triggers | Partial | `src/hooks.js`, `src/eventslog.js`, `src/watch/`; `test/hooks.test.js`, `test/watcher.test.js` | Hooks, events and watchers exist. Event logging is best-effort and bounded; durable, globally ordered event replay is not established. |
| 11. Scheduling | Partial / unverified | `src/goals.js`; `test/fleet.test.js`, `test/watcher.test.js` | Scheduling-related code exists; durable, timezone-aware scheduling, missed-run recovery and concurrency guarantees need a targeted audit. |
| 12. Reasoning/problem solving | Partial | `src/agent/refinement.js`, `src/brain/roles.js`; `test/refinement.test.js` | Optional bounded review and role preferences exist; confidence is not calibrated and measured model-quality gains are not established. |
| 13. Memory/knowledge | Partial | `src/learn.js`, `src/lessons.js`, `src/harness/`, `src/sessionsidx.js`; `test/learn.test.js`, `test/sessionsearch.test.js` | Project/session-oriented recall and indexing exist. Comprehensive scoped memory, provenance, deletion, encryption and isolation require separate validation. |
| 14. Context engineering | Partial | `src/agent/chat.js`, `src/agent/checkpoints.js`; `test/autocompact.test.js`, `test/context.test.js`, `test/checkpoints.test.js` | Compaction and checkpoints exist. Full context provenance, lossless recovery and all provider accounting guarantees are not established. |
| 15. Model/provider routing | Partial | `src/brain/router.js`, `src/brain/roles.js`, `src/brain/gateways/`; `test/router.test.js` | Gateway fallback and optional role preferences exist. Live capability/quality matrices, pricing and provider-version compatibility are not established by these tests. |
| 16. Computer use | Partial / unverified live | `src/tools/computer.js`, `src/tools/browser.js`; `test/computer.test.js`, `test/v042.test.js` | Desktop/browser adapters exist with external dependencies and permission checks. Live browser test skipped here; Wayland/X11 and real GUI coverage require environment-specific tests. |
| 17. Multimodal | Partial / unverified live | `src/tools/vision.js`, `src/tools/voice.js`, `src/voice.js`; `test/vision-inspect.test.js`, `test/v055.test.js`, `test/imageinput.test.js` | Image-inspection paths and WAV transcription/recording infrastructure exist. Provider vision support, live video decoding and complete real-time speech are not established by this baseline; no ffmpeg was present. |
| 18. Protocols/interoperability | Partial | `src/tools/mcp.js`, `src/mcpserver.js`, `src/mcphttp.js`; `test/mcp.test.js`, `test/mcpserver.test.js` | MCP-related components exist; other named agent/UI protocols and current-version conformance require primary-source research and compatibility testing. |
| 19. Security/trust | Partial | `src/permissions.js`, `src/workers/`, `docs/production-readiness.md`; `test/security.test.js`, `test/production-safety.test.js`, `test/approval-danger.test.js` | Controls and documented limitations exist. Shell, host networking, race resistance and multi-tenant isolation are not certified. |
| 20. Evaluation/observability | Partial | `src/eventslog.js`, `src/telemetry.js`, `scripts/intelligence-benchmark.mjs`, `scripts/capability-baseline.mjs`; `test/stream.test.js`, `test/capability-baseline.test.js` | Tests and event/benchmark utilities exist. Current baseline does not establish model quality, durable tracing or statistical performance. |
| 21. Self-improvement | Partial | `src/agent/refinement.js`, `src/learn.js`, `docs/intelligence-upgrade.md`; `test/refinement.test.js`, `test/learn.test.js` | Bounded advisory refinement and experience mechanisms exist. Governance, independent evaluations and controlled deployment of proposed improvements are not established as a full system. |
| 23. Linux/desktop | Partial / unverified live | `src/tools/computer.js`, `src/tools/browser.js`, `src/tools/shell.js`; `test/computer.test.js`, `test/v042.test.js`, `test/shell.test.js` | Shell and desktop/browser adapters are present; real desktop coverage and OS-level security need independent environment-specific testing. |
| 24. Cross-device/distributed | Unverified | `src/serve/`, `src/tools/background.js`; `test/serve.test.js`, `test/background.test.js` | Service and background components exist. Secure peer discovery, delegation, multi-tenant isolation and cross-device guarantees were not established. Do not expose the daemon as a multi-tenant service. |
| 25. Local/cloud inference | Partial | `src/brain/gateways/ollama.js`, `src/brain/gateways/`, `src/tools/cloud.js`; `test/router.test.js`, `test/v043.test.js` | Local gateway and cloud-tool integration code exist. The baseline does not verify an Ollama service, a live cloud account, performance, inference optimizations or arbitrary model support. |

## Streaming and user interface (radar sections 26–36)

| Capability | Status | Evidence and gap |
|---|---|---|
| Text/provider streaming | Partial | `src/brain/sse.js`, `src/terminal/streamthought.js`, `test/stream.test.js`; support varies by gateway. No unified claim about all provider event types. |
| Supervisor narration and result | Partial | `src/terminal/supervisor-ui.js`, `src/agent/supervised-run.js`, `test/supervisor-ui.test.js`; real earlier isolated TUI demonstration documented in `docs/openhands-supervisor.md`. Current baseline did not re-run it. |
| Event persistence/replay | Partial | `src/eventslog.js`, `src/terminal/replay.js`, `test/v037.test.js`; existing log is best-effort and size-capped, not a proven durable per-run sequence ledger. |
| Tool/subagent/approval streaming | Partial | `src/agent/subagents.js`, `src/terminal/repl.js`, `test/subagents.test.js`, `test/stream.test.js`; no single normalized versioned event envelope across all producers established. |
| Reasoning summaries | Unverified | Do not infer provider-authorized summaries from status narration or internal reasoning. Provider-specific support and permissions require explicit verification. |
| Multimodal/realtime events | Unverified | Image and voice components exist, but a unified audiovisual event protocol and live end-to-end behavior are not established. |
| Reconnect/backpressure/ordering | Partial / unverified | Individual streams and replay helpers exist; whole-run ordering, idempotent replay, backpressure and reconnect semantics need dedicated contracts and tests. |

## Initial Phase 1 increment after the baseline

`src/capabilities/registry.js` and `buddy capabilities` now expose a curated, metadata-only list of three built-in entries. `test/capability-registry.test.js` exercises schema validation, defensive copies and read-only CLI behavior. This is **not** dynamic discovery, a policy engine, health checking, execution authorization or the complete radar registry; see `docs/capability-registry.md`. The post-increment full suite separately reported 1,664 tests, 1,657 passed, 0 failed and 7 skipped on the same Node 20 environment; the JSON baseline remains the earlier Phase 0 measurement.

## Prioritized Phase 0 follow-up

1. Define the event envelope and compatibility adapter before replacing existing event producers.
2. Define a capability registry whose discovery/availability states never grant execution permissions.
3. Re-run isolated worker and verifier tests in a documented environment with Bubblewrap, and run the browser and SQLite integrations with their optional dependencies. Keep a separate record; do not rewrite skips as passes.
4. Threat-model worker control channels, host proxy, runtime mounts and staged promotion before relaxing its one-file limit. The namespace worker remains experimental.
5. Add acceptance-specific checks and durable event/recovery tests; keep hosted service and unsafe CI jobs disabled until their independent gates are met.
6. Verify current MCP/provider specifications from their primary sources before implementing versioned support; existing local source files alone do not establish current compatibility.

## Reproduce

From the repository root:

```sh
node --test test/capability-baseline.test.js
node scripts/capability-baseline.mjs --output docs/capability-baseline.json
```

The second command runs the full `npm test` suite and writes a local machine-readable record. It is an operator-invoked test run, not a hosted security scan or live-provider benchmark. Optional feature availability and test skips depend on the machine. The report omits raw test output to reduce accidental disclosure; run `npm test` directly for details.
