# Feature compatibility report

Revision 2026-12-24: HTTPS now goes through the loopback `buddy-net` helper,
`doctor` probes the first reachable gateway through it, and Ctrl+C is handled
by a SIGINT flag checked at step boundaries. Earlier notes that said TLS was
absent or that Ctrl+C had no hook are obsolete.

Status legend: **Ported** = behaviour preserved and tested; **Partial** = the
core is present, a documented part is missing; **Not ported** = absent, with a
reason; **Blocked** = absent because Rattle cannot express it today.

## 1. CLI

The original declares 31 subcommands plus 8 flags. This table is the full list,
read from `engineer-buddy --help` and from `src/index.js`.

| Command | Original | Rattle | Status |
|---|---|---|---|
| *(none)* | REPL | REPL | Ported |
| `-p "task"` | headless one-shot | headless one-shot | Ported |
| `ask "prompt"` | one-off brain query | one-off brain query | Ported |
| `doctor` | probe every gateway | probe the first reachable gateway, list all | Partial — HTTPS works through `buddy-net` when `net.proxyUrl` is set; not every gateway is probed |
| `benchmark` | benchmark suite | `bench` (different workloads, same spirit) | Partial — different harness |
| `models` | model catalogue | — | Not ported |
| `providers` | provider catalogue | — | Not ported |
| `discover` | gateway discovery | — | Not ported |
| `capabilities` | curated catalogue of its own modules | the port's own registry: every tool, slash command and skill as JSON, with the risk label the policy gate uses | Partial — same question, different content: the original describes its module catalogue, the port describes what the running binary can do |
| `self-audit` | gap report | — | Not ported |
| `init` | scaffold the harness | `init`, plus automatic scaffolding on every start | Ported |
| `toolsmith` | tool scaffolding | — | Not ported |
| `watch` | file watcher | — | Not ported |
| `update` | self-update | — | Not ported |
| `run-auto` | plan → focused turns → verify | plan model + readiness exist, no orchestrator | Partial |
| `supervise` | OpenHands supervisor | — | Not ported |
| `serve` | local HTTP service | — | Not ported |
| `channel` | channel bridge | — | Not ported |
| `goals` | goal scheduling | — | Not ported |
| `lessons` | lesson store | — | Not ported |
| `import` | session import | — | Not ported — needs the session store |
| `telemetry` | telemetry sink | — | Not ported |
| `notebook` | notebook editing | — | Not ported |
| `voice` | speech I/O | — | Not ported |
| `mcp-serve` | expose as MCP | — | Not ported |
| `pr-review` | GitHub skill | — | Not ported — needs the GitHub API layer |
| `fix-issue` | GitHub skill | — | Not ported — same |
| `dep-audit` | dependency audit | — | Not ported |
| `triage` | issue triage | — | Not ported |
| `release-notes` | changelog from git | — | Not ported |
| `tools` | *(no equivalent: `capabilities` prints a metadata catalogue)* | tool catalog, one line per tool | **New** |
| `policy "cmd"` | *(no equivalent: `self-audit` reports the boundary)* | prints `allow` or `deny: reason` | **New** — the boundary as a query, so it can be tested |
| `-c`, `-r <name>`, `--replay`, `--retrace` | JSONL sessions, replay, time travel | — | Not ported — needs the session store |
| `--worktree` | git worktree session | — | Not ported |
| `--yolo`, `--safe`, `--add-dir`, `--max-turns`, `--verify-cmd`, `--repair-turns`, `--verbose`, `-o json\|stream-json` | flags | — | Not ported |

Configuration replaces the flags that matter for a headless run: `BUDDY_CONFIG`,
`BUDDY_MODEL` and `BUDDY_MAX_STEPS` are read from the environment.

`compare/runner/cli-surface.mjs` checks this table mechanically: it reads the command
list from the original's own `--help`, runs every command this port claims to
implement, and fails if one of them is missing or exits non-zero.

## 2. REPL

| Surface | Original | Rattle | Status |
|---|---|---|---|
| Task entry | free text | free text | Ported |
| `/help /version /tools /todo /plan /cost /diff /gateways /clear /quit` | yes (69 slash commands; the old audit counted 38 after excluding aliases) | yes (12 commands) | Partial |
| `!cmd` | user shell | user shell, allowlisted | Ported |
| `#note` | project memory | appends to `.buddy/harness/MEMORY.md` | Ported |
| Step view | rich renderer | per-step line with tool, status, latency, gateway | Partial |
| Markdown, vim keys, diff view | yes | — | Not ported |
| Ctrl+C cancel | yes | SIGINT flag checked at a step boundary | Ported at step boundaries |
| Approval gate with diff preview | yes | policy verdict; `ask` is surfaced, not prompted | Partial |

## 3. Agent loop

| Behaviour | Original | Rattle | Status |
|---|---|---|---|
| Bounded ReAct, strict JSON | `maxSteps` | `max_steps` | Ported |
| Tool menu in system prompt | yes, with budget compaction | yes, without compaction | Partial |
| One repair ask | yes | yes | Ported |
| Truncation retry at doubled budget | yes | yes (`max_tokens * 2`, capped at 6000) | Ported |
| At most two repair calls | yes | yes (second retry only when still truncated) | Ported |
| Unknown tool → observation | yes | yes | Ported |
| Per-tool `maxCalls` | yes | yes (`bash` capped at 12) | Ported |
| Budget nudges at 2 and 1 | yes | yes | Ported |
| Forced wrap-up turn | yes | yes | Ported |
| Cooperative cancel | `AbortSignal` | SIGINT flag at step boundaries | Partial — no per-request abort |
| Hooks (`onStep`, `onUsage`, `route`) | yes | `steps` and `ledger` on the result | Partial |
| Plan → focused turn → verify | `orchestrator.js` | plan model only | Partial |
| Subagents, personas, batches | `subagents.js` | — | Not ported |
| Supervisor | `supervisor.js` | — | Not ported |

## 4. Brain

| Behaviour | Original | Rattle | Status |
|---|---|---|---|
| Ordered failover | yes | yes | Ported |
| Circuit breaker (N failures → cooldown) | yes | yes | Ported |
| Rate-limit parking with `Retry-After` | yes | yes | Ported |
| Round trips | yes | yes (2) | Ported |
| OpenAI-compatible request/response | yes | yes | Ported |
| Ollama native response shape | yes | yes (`message.content`, `eval_count`) | Ported |
| Usage extraction | yes | yes | Ported |
| Attempt telemetry | yes | `attempts` on the router | Ported |
| SSE streaming | `sse.js` | `sse_data_events` parser only, no streaming loop | Partial |
| Gateways | kilo, llm7, pollinations, duckai, ollama | kilo, llm7, pollinations, ollama (config-driven) | Partial — duckai's SSE path needs the streaming loop |
| HTTPS | yes | yes, through loopback `buddy-net`; direct `https://` in `http.rt` is still refused | Ported via bridge — `buddy-next/rust/buddy-net/` owns TLS; core sends HTTP to `net.proxyUrl` |
| Routing memory, second provider layer | yes | — | Not ported |

## 5. Tools

| Tool | Rattle | Notes |
|---|---|---|
| `fs_read` | Ported | scoped to the workspace root |
| `fs_write` | Ported | creates parents |
| `fs_append` | Ported | |
| `fs_replace` | Ported | exactly-once, or `replace_all`; reports a miss |
| `fs_edit` | Ported | alias of `fs_replace`, same contract as the original |
| `fs_list` | Ported | capped, sorted |
| `fs_search` | Ported | capped, skips `.git`/`node_modules`/`target` |
| `glob` | Ported | memoised matcher, workspace-relative |
| `bash` | Ported | allowlist + timeout + output cap + scrubbed env |
| `todo` | Ported (model) | plan lives in the session |
| `say` | Ported | ends the turn with a message, exactly as `finish` does in the original |
| `multi_edit` | Ported | all-or-nothing: every edit is checked before anything is written |
| `bash_bg`, `bash_output`, `kill_shell`, `stty` | Not ported | needs a job table and PTY |
| `git`, `git_write`, `gh`, `ghapi`, `gitlab` | Not ported | `git` is reachable through `bash` for read-only shapes |
| LSP tools (5) | Not ported | needs a JSON-RPC stdio client |
| `test` | Partial | framework detection (go, pytest, node --test, npm) then the vetted shell; no coverage, no `rerun_failures` |
| `perf` | Not ported | |
| `http`, `web_fetch` | Partial | `http.rt` is the client; no tool wrapper; direct `https://` is refused, while the brain reaches HTTPS through `buddy-net` |
| `web_search`, `browser`, `computer` | Not ported | need an API key, a browser driver, a display |
| `skill` | Ported | loads `.buddy/harness/skills/<name>/SKILL.md` on demand; the catalog (names + descriptions) rides in the system prompt |
| `task`, `planmode`, `exit_plan` | Not ported | subagents / plan mode |
| `time_travel`, `time_travel_apply` | Partial | `diff::apply_hunks` is the primitive |
| `mcp`, `cloud`, `containers`, `db`, `notebook`, `vision`, `voice` | Not ported | external services |
| 30 toolchain tools | Not ported | external binaries |

Ported: 14 of ~78 declared names — the twelve the original lists in
`CORE_TOOLS` (`fs_read`, `fs_write`, `fs_edit`, `fs_replace`, `fs_append`,
`fs_list`, `fs_search`, `glob`, `bash`, `test`, `todo`, `say`), plus
`multi_edit` and `skill`. `build/native/buddy capabilities` prints exactly this
set, so the count can be checked against the binary rather than against this
table. The rest are integrations, and each row says why it is absent.

## 5b. Context the model sees

The original fills the system prompt from three places beyond the harness: a
repo map, an environment block, and a protocol preamble. The port now has two
of the three.

| Piece | Original | Rattle | Status |
|---|---|---|---|
| Repo map | `agent/repomap.js`, aider-style | `repomap.rt` | Ported, with two differences below |
| Ranking | git churn (300 commits), then name | same | Ported |
| Cap | 2,800 chars, 150 files, 8 symbols | same numbers | Ported |
| Symbol extraction | regex per language, indent-0 | prefix match per language, indent-0 | Ported — same languages, simpler matcher |
| Symbol ordering within a file | by reference count (token count minus definitions) | declaration order | **Not ported** — the reference pass costs a second full read per file |
| Environment block | cwd, OS, git branch, node version | cwd only | Partial |
| Protocol preamble | ~2k chars of rules and examples | shorter | Partial — see `08-benchmarks.md` |

Measured effect on a one-file workspace: the map adds ~120 bytes; on the
original's own tree the port's first-turn prompt is 5.5 kB against the
original's 15.5 kB (`compare/runner/e2e_loop.mjs` prints both).

## 5a. Harness, skills and memory

The original carries a user-editable harness into every turn: five markdown
components under `.buddy/harness/` (systemprompt, guardrails, MEMORY,
tool_guidance, skills) plus a skills catalog. The port reads the same directory,
with the same defaults, the same size caps and the same section order:

| Piece | Original | Rattle | Status |
|---|---|---|---|
| Scaffolding | `init`, and on first session | `init`, and on every start | Ported |
| Defaults | `harness/defaults.js` | `harness.rt` constants | Ported — same text |
| Size caps | 16k/8k/16k/12k/8k chars | same numbers | Ported |
| `@path` memory imports | 4k per file, 8k total, depth 3, cycles refused with a visible marker | same | Ported |
| Section order | who you are → memory → tool guidance → skills → guardrails | same | Ported |
| Skills catalog | names + descriptions in the prompt | same | Ported |
| Skill invocation | `skill` tool, `/name` in the REPL | `skill` tool | Partial — no REPL slash form |
| Output styles, `/learn`, lesson recency | present | — | Not ported |

`compare/runner/cli-surface.mjs` checks the prompt assembly indirectly (the port's
one-shot run carries the harness sections); `harness.rt`'s seven unit tests
check the rest.

## 6. Policy and safety

| Behaviour | Original | Rattle | Status |
|---|---|---|---|
| `Tool(spec)` grammar | yes | yes | Ported |
| Shell globs in specs | yes (`*`, `**`) | yes (`*`, `**`, case-insensitive) | Ported |
| DENY wins over ALLOW | yes | yes, and tested | Ported |
| Default mode `ask`/`allow` | yes | yes | Ported |
| User + project settings merge | yes | project file + defaults | Partial |
| `domain:` rules | yes | yes | Ported |
| Shell hard rejects | yes | yes, and tested | Ported |
| Shell allowlist | blocklist: one simple command, destructive shapes refused | allowlist on top of the same blocklist | Ported, stricter — 33/38 verdicts agree on a shared corpus; the port additionally refuses `kill`, `pkill`, `bash -c` and any program it does not name |
| Timeout, output cap, scrubbed env | yes | yes | Ported |
| Sandbox (bubblewrap), workers | yes | — | Not ported |
| Checkpoints / rewind | yes | — | Not ported |
| Audit trail | yes | — | Not ported |

## 7. Persistence

| Behaviour | Original | Rattle | Status |
|---|---|---|---|
| JSONL sessions, resume, export | yes | — | Not ported |
| Project memory (`MEMORY.md`) | read at startup, `#note` appends, `/memory` shows | same, minus the `@path` import listing in `/memory` | Ported |
| Goals / fleet scheduling | yes | — | Not ported |
| Event log, hooks, watcher | yes | — | Not ported |
| Config file | `.buddy/settings.json` | `buddy.config.json` | Different path, same idea |

## 8. Summary

| Area | Ported | Partial | Not ported / blocked |
|---|---:|---:|---:|
| CLI commands | 6 | 2 | 10 |
| REPL surface | 3 | 3 | 2 |
| Agent loop | 10 | 3 | 3 |
| Brain | 9 | 2 | 2 |
| Tools | 13 | 2 | 63 |
| Policy/safety | 9 | 1 | 3 |
| Persistence | 0 | 1 | 4 |

Whether the *Rattle compiler* accepts this port is a different question,
answered in [12-rattle-compatibility.md](12-rattle-compatibility.md).

The pattern is consistent: the **deterministic core** is ported and tested; the
**integrations and the presentation layer** are not. That is a scope decision,
not a limitation of Rattle. HTTPS is no longer a Rattle blocker: it is handled
by the separate Rust `buddy-net` helper, and the core remains HTTP-only.
