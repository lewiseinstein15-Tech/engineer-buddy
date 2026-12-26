# Buddy Code — Source Audit

Baseline: `lewiseinstein15-Tech/engineer-buddy` @ default branch, package version `0.78.0`.
Audit method: full tree walk, per-directory LOC count, export/tool/slash-command extraction,
read of every core subsystem file, and a run of the repository's own test harness.

## 1. Size and shape

| Area | Files | LOC |
|---|---:|---:|
| `src/` (runtime) | 163 | 42,716 |
| `test/` | 159 | 28,760 |
| `scripts/` (drills, benchmarks) | 43 | 9,461 |
| `docs/` | 19 | 1,996 |
| `desktop/` (PWA shell) | 3 | 525 |
| **Total tracked** | **447** | **~83,500** |

Runtime LOC by subsystem:

| Subsystem | LOC | Role |
|---|---:|---|
| `src/` (root: config, diff, permissions, session, goals, learn, hooks, plugins, mcpserver, selfaudit, telemetry…) | 10,527 | CLI entry, policy, persistence, integrations |
| `src/tools/` | 10,799 | 30 tool modules, ~78 declared tool names |
| `src/terminal/` | 7,831 | REPL, renderer, markdown, vim keys, diff view, replay, rewind |
| `src/agent/` | 3,860 | ReAct loop, orchestrator, subagents, supervisor, checkpoints, LSP, repomap, symbols |
| `src/inference/` | 2,741 | Provider registry, discovery, secrets, rendering |
| `src/skills/` | 1,309 | 5 GitHub skills |
| `src/brain/` | 1,107 | Gateway router, 5 keyless gateways, SSE, usage, roles |
| `src/serve/` | 1,009 | Daemon, lease, run-token, delivery |
| `src/harness/` | 523 | Harness² scaffold, defaults, output styles |
| `src/workers/` | 478 | Isolated workers (bubblewrap/namespace), OpenHands bridge |
| `src/capabilities/` | 475 | Capability registry, runtime manifest, policy |
| `src/watch/` | 261 | Filesystem watcher |
| `src/events/` | 101 | Bounded subscriber, supervisor stream |

Dependencies: **zero runtime npm dependencies**. Only Node built-ins
(`node:child_process`, `node:fs`, `node:http`, `node:readline`, `node:crypto`,
`node:util`, `node:os`, `node:path`, `node:worker_threads`). Node >= 20.

## 2. Entry points and CLI surface

Single binary `src/index.js` (`buddy` / `engineer-buddy`). Modes:

| Command | Behaviour |
|---|---|
| *(none)* | Interactive REPL in cwd |
| `-p "task"` | Headless one-shot autonomous task |
| `-p` with stdin | Task piped on stdin |
| `-c` / `-r <name>` | Continue newest / resume named session |
| `--replay [name]` | Step-by-step replay from session timestamps |
| `--retrace [name]` | Time-travel: rebuild file timeline, swap steps, apply what-if |
| `run-auto "task"` | Plan once → one focused turn per ready item → verify → repeat |
| `supervise "task"` | Experimental OpenHands supervisor |
| `init` | Scaffold `.buddy/harness/` |
| `doctor` | Probe every gateway |
| `ask "prompt"` | One-off brain query |
| `capabilities` | Curated metadata + live runtime manifest |
| `self-audit [--json]` | Evidence-backed gap report |
| `toolsmith <name>` | Scaffold a user tool |
| `watch` | Coalesced filesystem change rows |
| `update [--check]` | Self-update from git tag |
| `pr-review` / `fix-issue` / `dep-audit` / `triage` / `release-notes` | GitHub skills |
| `mcp-server` | Expose Buddy as an MCP server |

Flags: `--version`, `--help`, `--yolo`, `--safe`, `--add-dir`, `--worktree`,
`-o text|json|stream-json`, `--max-turns`, `--verify-cmd`, `--repair-turns`,
`--resume-in-progress`, `--debounce`, `--max-events`, `--verbose`.

Exit codes: `0` handled (success, skip, or graceful failure — CI-safe),
`2` usage/config error.

## 3. REPL surface

38 slash commands:

`/agents /c /capabilities /context /copy /cost /d /diff /effort /events
/experience /export /gateways /hooks /init /learn /map /mcp /memory /new
/permissions /plan /plans /plugin /providers /quit /replay /retry /s /sandbox
/sessions /skills /stats /status /stream /supervise /terminal-setup /todo
/tools /vim /yolo`

REPL behaviours: `!cmd` runs the user's own shell; `#note` writes project
memory; Ctrl+C interrupts the running task (twice quits); markdown rendering;
vim keybindings; approval gates with diff preview.

## 4. Agent reasoning loop (`src/agent/agent.js`, 283 LOC)

A **bounded ReAct loop** with a strict-JSON wire protocol (chosen because small
free models handle JSON better than function calling):

1. `systemPromptFor(tools)` renders a tool menu with a prompt budget
   (`describeTools` compacts non-core tools to one sentence when over budget).
2. Each step: `router.chat(history, {maxTokens, chain?})` → `extractJson(text)`.
3. **Protocol-repair ladder**: on violation, one repair ask at the same budget;
   if the reply was cut off by the output token limit, a second ask at a
   doubled budget with a "split the payload" teaching message. At most two
   repair calls per step.
4. Tool dispatch: unknown tool → error observation; per-tool `maxCalls` cap;
   exceptions caught into `ERROR: …` observations.
5. Budget nudges at 2 and 1 remaining steps; a **forced wrap-up turn** after
   budget exhaustion that forbids tools and demands a `finish` payload.
6. Cooperative cancel: `AbortSignal` checked at every step boundary; the step
   in flight completes (`{finished:false, aborted:true}`).
7. Hooks: `onStep`, `onUsage`, and a `route` hook for per-step model routing.

`src/agent/orchestrator.js` (311 LOC) adds plan → focused-turn → verify →
mark-done loops (`run-auto`), verify-command detection, repair turns.
`src/agent/subagents.js` (472 LOC) adds personas, tool allowlists, budgets,
bounded batches. `src/agent/supervisor.js` + `supervised-run.js` add the
OpenHands supervisor path. `src/agent/refinement.js` adds bounded review/repair.

## 5. Brain / model integration (`src/brain/`)

- `router.js` (387 LOC): ordered failover across gateways, circuit breaker
  (N consecutive failures → cooldown), rate-limit parking with exact
  `Retry-After`, round-trips, offline fallback (ollama), full attempt telemetry.
- Gateways: `kilo`, `llm7`, `pollinations`, `duckai`, `ollama` — all
  OpenAI-compatible chat completions over HTTPS (ollama over plain HTTP).
- `sse.js`: streaming fetch + incremental SSE parse (`stream_options.include_usage`).
- `usage.js`: token estimation and extraction; `routing-memory.js`: learned routing.
- `src/inference/`: a second provider layer (openai, cloudflare, cohere, gemini),
  discovery sources, secrets storage, rendering.
- All gateway traffic is HTTPS to keyless providers; no API key required.

## 6. Tools (`src/tools/`, ~78 declared names)

| Family | Tools |
|---|---|
| File ops | `fs_read fs_write fs_edit fs_replace fs_append fs_list fs_search read_file write_file replace_in_file append_to_file list_files search_code glob multi_edit` |
| Shell | `bash bash_bg bash_output kill_shell stty` |
| Git/GitHub | `git git_write gh gittool ghapi gitlab` |
| Code intelligence | `lsp_diagnostics lsp_goto_def lsp_refs lsp_rename lsp_complete go_to_def find_refs symbol_search impact` |
| Verification | `test perf` |
| Web/network | `http web_fetch web_search browser` |
| Orchestration | `task todo skill planmode exit_plan harness_inspect harness_propose plugins` |
| Memory/time | `time_travel time_travel_apply` |
| Integrations | `mcp cloud containers db notebook nb_read nb_edit computer vision voice_transcribe secret workspace_add/list/remove` |
| Toolchains | `adb avrdude emcc esptool openocd picotool xcodebuild gradle java uv wasmer wasmtime workerd ollama frontier` |

## 7. Policy, safety, persistence

- `permissions.js` (173 LOC): rule grammar `Tool(spec)` with shell globs,
  DENY-first verdict, user+project settings merge, never throws on junk.
- `tools/shell.js`: command allowlist + hard rejects (pipes, `&&`, `;`,
  backticks, `$(`, curl, wget, chmod, chown, eval), timeout, output cap,
  scrubbed env.
- `sandbox.js`, `workers/isolated-*.js`: bubblewrap/namespace isolation.
- `agent/checkpoints.js` (246 LOC): pre-write snapshots for rewind.
- `session.js` / `sessionsidx.js`: JSONL sessions, search, export, import.
- `goals.js` (1,124 LOC): scheduled goals / fleet.
- `eventslog.js`, `hooks.js`, `watch/`: bounded event log, hooks, watcher.
- `harness/`: `systemprompt`, `guardrails`, `MEMORY.md`, tool guidance, skills.

## 8. Feature inventory (behavioural)

1. Interactive REPL coding agent with approval gates and diff preview.
2. Headless one-shot and stream-JSON modes.
3. Multi-turn sessions with resume, replay, and deterministic time-travel.
4. Bounded ReAct loop with protocol repair and forced wrap-up.
5. Multi-gateway keyless model failover with circuit breaking.
6. Local model support (ollama) over plain HTTP.
7. File read/write/edit/replace/append/search/glob, multi-edit.
8. Shell execution under allowlist + approval.
9. Git read/write tools; GitHub API tools; GitLab tools.
10. LSP client: diagnostics, definitions, references, rename, completion.
11. Repo map + symbol index + impact analysis.
12. Subagents with personas/allowlists/budgets; parallel batches.
13. Plan/todo v2 with dependency-ordered execution and verify loop.
14. MCP client and MCP server.
15. Plugins, packs, user tools (toolsmith), skills loader.
16. Web fetch/search, browser automation, computer use.
17. Vision (image inspect), voice (WAV transcribe), notebook read/edit.
18. Containers, DB, cloud tool integrations.
19. Capability registry + runtime manifest + self-audit.
20. Watcher, hooks, event log, telemetry, goals/fleet scheduling.
21. Daemon mode with leases and run tokens (`src/serve/`).
22. Five GitHub CI skills.
23. Desktop PWA shell (`desktop/`).
24. Doctor (gateway probing), update, worktree isolation.

## 9. Test surface

159 test files, `node --test` with a deterministic setup shim. The repository's
own recorded baseline (`docs/capability-inventory.md`) reports **1,659 tests,
1,652 passed, 0 failed, 7 skipped** on Node 20.20.2. Tests use local HTTP
fixtures (`examples/mock-gateway.js`, `fixtures/mini-mcp.js`) rather than live
providers; several integration tests skip when `bwrap`, SQLite, or Playwright
are absent.

## 10. Observations relevant to a rewrite

- The **pure, deterministic core** is small relative to the whole: JSON
  extraction/repair, the ReAct state machine, permission matching, diff
  parsing, token accounting, todo/plan ordering, and the tool schema.
- The **impure perimeter** is large: HTTPS streaming to 5+ providers, SSE,
  child processes, LSP over stdio, MCP over HTTP/stdio, browser automation,
  filesystem watching, PTY/terminal rendering.
- The agent loop is already **explicitly bounded** (`maxSteps`), which makes a
  termination proof meaningful in a dependently-typed language.
- The protocol parser is **defensive and total by construction** (never throws),
  which makes it a good formal-verification target.
- Everything is dynamically typed JSON at the boundaries; a typed rewrite must
  own JSON parsing itself to gain guarantees.
