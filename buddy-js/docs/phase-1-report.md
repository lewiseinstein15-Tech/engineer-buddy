# Phase 1 report: capability registry and policy foundation

**Status: incomplete — do not start the next phase on the basis of this report alone.** This report records the implemented foundation and remaining acceptance gaps; it does not represent the entire roadmap phase as complete.

## Built

- Version-1 bounded, in-memory, closed-shape capability registry and read-only `buddy capabilities [--category NAME]` inspection. Eleven curated entries cover agent, worker, provider, tool, skill, MCP, workflow and extension families, not the full product. Entries identify discovery separately from installation, configuration, authorization, health and usability, which remain unevaluated. Optional local inspection checks source-file presence only, and opt-in local discovery lists skill, project MCP, plugin and configured-provider names without starting them; neither checks service readiness. `model` is a recognized category; no model entry is claimed verified. Registry metadata cannot invoke a capability.
- SDK-local supervisor capability selection is explicitly approved, revalidated against current local selection, checked against existing deny rules and snapshotted before execution. Unknown or incompatible selected skills and MCP configurations are denied. An opt-in per-run SDK action-category gate denies ungranted categories before the operator approval callback; an optional exact-file confirmation filter narrows file-editor actions but does not enforce OS path or network isolation. An optional allowlist restricts only the supervisor planner/reviewer router, without fallback to excluded gateways; optional invocation-local budgets bound planner/reviewer calls and serialized input bytes. A bounded in-memory decision record carries a reason and counts without raw selected content. Details and limits: `docs/supervisor-capability-policy.md`.
- Ordinary chat offers a per-turn exact tool-name gate; one-shot CLI strict mode disables hooks and MCP startup and rejects nested task delegation. The gate does not constrain tool-internal effects. Existing permissions, approval prompts, providers and the original TUI remain in place. The CLI displays the policy decision for selected skills/MCP. The original TUI provides `/capabilities` inspection. The optional bounded decision summary excludes action contents and reports dropped records; neither it nor the registry is a durable audit log.
- Tests include discovery versus approval, deny precedence, configuration tampering, unsupported MCP, no-start on denial and an offline simulated SDK worker consuming a snapshotted selection. These are fixture tests, not security certification or a live integration test.

## Acceptance status

| Roadmap requirement | Status |
| --- | --- |
| Versioned registry covering tools, skills, MCP, workers, providers, models and extensions, with full metadata | Partial: schema and eleven curated entries across eight families. Local skill/MCP/plugin/provider metadata discovery is opt-in but not comprehensive; provenance/compatibility schema is incomplete. |
| Distinct discovered, installed, configured, authorized, healthy and usable states | Partial: separately exposed; optional source-file and local configuration observations are available, but complete installation, authorization, health and usability remain unevaluated. |
| Per-run least-privilege grants for workspace, commands, network, data, providers, skills, MCP and external effects | Partial: selected SDK-local skills and MCP are checked; opt-in SDK action-category grants are enforced at the confirmation callback. Planner/reviewer provider adapters may be allowlisted and input/call budgets applied, and an optional exact-path filter checks file-editor confirmations; ordinary chat exposes an opt-in direct tool-name gate in its API and one-shot CLI; worker egress, OS filesystem isolation, network and other scopes are not enforced by these checks. Host execution remains unsandboxed. |
| CLI/TUI inspection and audit-friendly policy decisions | Partial: read-only CLI and TUI listings, local source checks, policy callbacks and optional bounded summaries; no durable policy audit. |
| Schema migrations, bounded storage, redaction and errors | Partial: bounded in-memory registry, validated size-bounded JSON interchange and explicit private local snapshot storage. No earlier-version migration or complete secret-redaction guarantee; storage is not an audit log. |
| Discovery does not grant execution; authorization/denial; unknown/incompatible rejection; compatibility | Tested for the selected supervisor capability path and registry; not established for every existing tool, provider, extension or execution path. |

## Remaining before phase completion

1. Inventory and safely represent all relevant existing tool, skill, MCP, provider/model, worker and extension sources; distinguish configured/installed/healthy states using explicit, non-invasive probes.
2. Implement and enforce per-run workspace, command, network, data, provider and side-effect grants across the relevant runtime boundaries, with explicit deny/approval semantics and compatibility tests. Do not claim process isolation from policy checks.
3. Add migration and stronger crash-durability, concurrency and access controls if durable records are required. Define failure behavior and secure redaction; do not silently imply audit durability.
4. Exercise denial, unknown/incompatible paths and non-regression across all integrations, with actual runtime tests where available. Independently assess security-sensitive enforcement.

## Validation and limitations

Run `npm test` for the full suite and `node --test test/capability-registry.test.js test/supervisor-capabilities.test.js test/supervisor-policy.test.js` for targeted coverage. See the actual command output for counts and skipped tests. Existing Linux namespace and other environment-dependent integration tests may be skipped. No live MCP service, hostile concurrent filesystem test, multi-tenant isolation audit or full policy coverage is claimed here.
