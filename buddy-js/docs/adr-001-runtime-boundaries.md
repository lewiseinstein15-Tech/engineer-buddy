# ADR 001: Runtime boundaries, compatibility and evidence

**Status:** Proposed Phase 0 architecture decision; implementation must be delivered and tested incrementally.  
**Applies to:** Engineer Buddy on Linux/desktop.  
**Related:** `docs/agentic-build-plan.md`, `docs/capability-inventory.md`, `docs/openhands-supervisor.md`, `docs/production-readiness.md`.

## Context

Buddy already has a TUI, tool permissions, providers, subagents, event logging and an experimental OpenHands supervisor. These subsystems overlap but do not yet share a fully durable run ledger, normalized event contract or comprehensive capability/policy registry. Local SDK execution is not sandboxed; the separate namespace worker is experimental. Repository tests, model output, tool output, installed packages and third-party servers may execute or direct unsafe operations.

## Decision

1. **Keep the existing TUI and provider ecosystem.** Add versioned interfaces and adapters rather than replacing working behavior or requiring one paid provider. Optional runtimes remain optional; verify dependencies and platform support before use.
2. **Separate discovery from authorization.** A registry entry may describe an installed capability, but execution requires a policy decision and any necessary explicit user approval. An unknown or unsupported security path fails closed.
3. **Separate orchestration from model internals.** Plans, reviews, loops and summaries are application-level mechanisms. Claims about hidden reasoning, recurrent architectures, attention or KV cache require evidence of the actual model/runtime mechanism.
4. **Separate event classes and evidence.** Final user responses, activity narration, actual tool events, provider-authorized reasoning summaries and verification results are distinct. Events need version, run identity, sequence, source and privacy rules. Migration must preserve current consumers. Existing best-effort event logs are not represented as a durable ordered ledger.
5. **Make recovery explicit.** A future durable run store must record transitions and interrupted/unknown side effects, guard against duplicate execution and require appropriate manual decisions. Workspace and policy changes must be checked; retries, timeouts and budgets are bounded.
6. **Isolate untrusted execution at an OS/runtime boundary.** Separate coordinator, worker, verifier, staged outputs, provider credentials and host network where technically possible. Approved changes must be reviewed and promoted. The current namespace mode is a prototype, not an independently validated security boundary.
7. **Measure before extending.** A capability is reported as implemented only with supporting code, tests and actual availability. Simulated tests, live tests and vendor claims are labeled separately. Security audit and production/multi-tenant suitability need independent evidence.
8. **Introduce changes behind flags with tests and rollback.** Avoid broad new dependencies unless justified; specify schema versions, migrations and compatibility. No automatic self-modification of privileged policy or production code.

## Trust-boundary map

```text
User ─ authorization/consent ─► TUI / coordinator
                                   │
Untrusted model / task / repo ─────┤ treated as data; outputs validated
                                   │
External provider ◄─ scoped model-data disclosure ─ policy + routing
                                   │
MCP / skills / plugins ◄─ explicit authorization ─ sandbox/lifecycle boundary
                                   │
Worker + tests ◄─ isolated execution, no ambient host credentials
                                   │
Staged artifacts ─ user-approved promotion ─► checkout
                                   │
Evidence + review ─ truthful final state ─► user
```

This is the target boundary. Current local SDK/legacy paths and normal host verification do not provide this isolation; consult the supervisor guide before use. Provider calls and artifact handling can expose source data even when credentials are separated.

## Consequences and unresolved work

- The design favors compatibility and observable, bounded behavior over a big-bang replacement. Adapters and migrations add complexity that must be tested.
- File promotion, storage durability, proxy controls, process cleanup and network defenses need threat modeling and race-aware tests; approval alone cannot guarantee safety.
- User-visible model summaries are included only when a provider explicitly supports and permits them. In all other cases use truthful status events, not fabricated thoughts.
- Costs may be unknown; token limits are not a guaranteed monetary budget. Local and cloud data flows must be explained.
- Do not enable unattended write-capable CI or expose the daemon for untrusted multi-tenant use until the separate gates in `docs/production-readiness.md` are satisfied.
- Research new protocols and model versions using current primary sources before adoption; the project does not claim every item in the radar is available or implemented.

## Validation

Run the baseline command and targeted tests recorded in `docs/capability-inventory.md`. Future PRs must identify the relevant trust boundary, acceptance criteria, feature flag, rollback path and tests, including failure and denial cases. Passing tests alone does not constitute a security certification.
