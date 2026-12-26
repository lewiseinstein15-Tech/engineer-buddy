# Pre-rattle feature audit

Status date: 2026-12-26. This is a source-level audit of the old Buddy at tag
`pre-rattle` (`4890ba8`, JavaScript `0.78.0`) against the current Rattle binary
at `main`/`b12e138`.

The old tree is the behavioural oracle. It was not edited. The current binary
was built by `buddy-next/scripts/rattle-native.sh`; its catalogue is the output of
`build/native/buddy capabilities`.

Statuses:

- **Ported** — the behaviour exists in the current Rattle implementation.
- **Partial** — a subset exists; the missing part is named.
- **Missing** — no implementation in the current Rattle version.
- **New** — a Rattle-only surface with no old equivalent.

This audit separates *surface names* from *integration breadth*. A command can
be present while an old flag or subcommand is still missing; those are listed.

## 1. CLI commands and flags

The old `--help` and dispatch in `buddy-js/src/index.js` expose 31 command
families plus aliases, session flags, worktree isolation and output-format
flags. The old parser also accepts command-specific flags; those are owned by
the command row rather than by the main surface.

| Old command / flag | Current Rattle | Status and gap |
|---|---|---|
| default `chat` / `engineer-buddy` | `buddy` REPL | Ported as a line REPL; the old rich TUI is missing |
| `-p` / `--prompt` / `run` | `buddy -p` | Ported |
| `ask "prompt"` | `buddy ask` | Ported |
| `doctor` | `buddy doctor` | Partial: probes the first reachable gateway; no full workspace sweep, `--json` or `--brain` parity |
| `benchmark` | `buddy bench` | Partial: different workloads and output; old benchmark's seven scored dimensions are absent |
| `models` | — | Missing: model catalogue and task-aware selection |
| `providers` / `provider` | — | Missing: provider registry, auth, keys, quotas and probes |
| `discover` | — | Missing: public free-model catalogue discovery |
| `capabilities` | `buddy capabilities` | Partial: current tool/command/skill registry, not the old module catalogue; no `--category`, `--runtime`, `--discover` |
| `self-audit` | — | Missing |
| `init` | `buddy init` | Ported |
| `toolsmith` | — | Missing: user tool scaffolding and install gate |
| `watch` | — | Missing: workspace watcher |
| `update` | — | Missing: self-update and `--check`/`--force` |
| `run-auto` | — | Partial: plan primitives exist; no plan → focused turn → verify orchestrator |
| `supervise` | — | Missing: OpenHands supervisor |
| `serve` | — | Missing: resident service, delivery ledger, control socket |
| `channel` / `channels` | — | Missing: webhook inbox and channel bridge |
| `goals` / `goal` | — | Missing: scheduled objectives and history |
| `lessons` / `lesson` | — | Missing: cross-session experience recall |
| `import` | — | Missing: session import |
| `telemetry` / `metrics` | — | Missing: event metrics and OTLP export |
| `notebook` / `nb` | — | Missing: notebook cell editor |
| `voice` | — | Missing: recorder, WAV transcription and voice status |
| `mcp-serve` | — | Missing: expose Buddy as an MCP stdio server |
| `pr-review` | — | Missing: GitHub PR skill |
| `fix-issue` | — | Missing: GitHub issue-to-PR skill |
| `dep-audit` | — | Missing: dependency audit skill |
| `triage` | — | Missing: issue triage skill |
| `release-notes` | — | Missing: release-notes skill |
| `--version` / `-v`, `--help` / `-h` | `buddy --version`, `--help` | Ported |
| `--worktree` | — | Missing: git worktree isolation |
| `-c`, `-r <name>`, `--replay`, `--retrace` | — | Missing: no session store, replay or time travel |
| `--yolo`, `--safe`, `--add-dir`, `--max-turns`, `--verify-cmd`, `--repair-turns`, `--verbose`, `-o/--output-format` | environment variables only (`BUDDY_CONFIG`, `BUDDY_MODEL`, `BUDDY_MAX_STEPS`) | Missing or partial: no equivalent flags, no additional directory mount, no `--json`/`stream-json` output |

The current CLI also has `tools` and `policy`, which are **New** surfaces.

## 2. REPL and slash commands

The old `SLASH_COMMANDS` array has **69** names (68 descriptions; `/retry` has
no description). The current Rattle catalogue has **11** slash commands plus
`!cmd` and `#note`. Ten old slash names overlap.

Where did the earlier **38** figure come from? It is the count in
`buddy-js/docs/01-audit.md`, which predates `0.78.0`. That file labels the list
"38 slash commands" but its own backticked list contains 41 names; the three
aliases `/c`, `/d`, and `/s` account for the difference (41 − 3 = 38). The
0.78.0 array is the authoritative surface, and it has 69 entries. The old list
also omits commands added later, including `/compact`, `/model`, `/models`,
`/rewind`, `/share`, `/theme`, `/why`, and `/voice`.

| Old slash | Current | Status and gap |
|---|---|---|
| `/help` | `/help` | Ported |
| `/tools` | `/tools` | Ported |
| `/todo` | `/todo` | Ported |
| `/cost` | `/cost` | Ported |
| `/quit` | `/quit` | Ported |
| `/clear` | `/clear` | Partial: clears the result, not the screen and conversation |
| `/plan` | `/plan <title>` | Partial: current plan record, not the old plan-mode toggle |
| `/diff` | `/diff` | Partial: current `git diff --stat`; no full diff/scope view |
| `/gateways` | `/gateways` | Partial: lists names; does not health-probe the chain |
| `/memory` | `/memory` | Partial: prints the file; does not list `@path` imports |
| `!cmd` | `!cmd` | Partial: allowlisted shell, not the old user shell surface |
| `#note` | `#note` | Ported |
| `/version` | — | New in Rattle; not an old surface |

**Missing old slash commands (59):** `/supervise`, `/capabilities`, `/new`,
`/screen`, `/compact`, `/context`, `/map`, `/model`, `/models`, `/use`,
`/providers`, `/provider`, `/stats`, `/effort`, `/events`, `/stream`, `/retry`,
`/permissions`, `/agents`, `/skills`, `/mcp`, `/tasks`, `/plans`, `/rewind`,
`/hooks`, `/docs`, `/rename`, `/branch`, `/fork`, `/share`, `/verbosity`,
`/theme`, `/output-style`, `/statusline`, `/why`, `/compare`, `/experience`,
`/learn`, `/review`, `/init`, `/export`, `/sessions`, `/resume`, `/status`,
`/yolo`, `/sandbox`, `/audit`, `/plugin`, `/exit`, `/add-dir`, `/report`,
`/copy`, `/terminal-setup`, `/vim`, `/ci`, `/pr-comments`, `/channels`,
`/dictate`, `/voice`.

The old slash palette, autocomplete, history, multiline draft, vim mode,
markdown rendering, diff cards, tool cards, static/dynamic regions and resize
handling are all absent from the current line REPL.

## 3. Tools

The old static tool catalogue found by scanning `name:` in
`buddy-js/src/tools` has **75** names; `say` is the implicit final tool. The
current Rattle catalogue has **14**: `fs_read`, `fs_write`, `fs_append`,
`fs_replace`, `fs_edit`, `multi_edit`, `fs_list`, `fs_search`, `glob`, `bash`,
`test`, `todo`, `say`, `skill`.

### Ported (11)

`fs_read`, `fs_write`, `fs_append`, `fs_replace`, `fs_edit`, `multi_edit`,
`fs_list`, `fs_search`, `glob`, `todo`, `say`.

### Partial (3)

| Tool | Missing part |
|---|---|
| `bash` | Strict allowlist and no job table/PTY; no background shell, no `bash_output`, no `kill_shell`, no `stty`; output is capped and synchronous |
| `test` | Framework detection and the vetted shell exist; no coverage, failure rerun, or structured test cards |
| `skill` | Tool exists, but only the `commit-message` skill is installed; no full old skills catalogue or `/name` invocation |

### Missing (62 static old names)

`adb`, `append_to_file`, `avrdude`, `bash_bg`, `bash_output`, `browser`,
`cloud`, `computer`, `containers`, `db`, `emcc`, `esptool`, `exit_plan`,
`find_refs`, `frontier`, `gh`, `git`, `git_write`, `go_to_def`, `gradle`,
`harness_inspect`, `harness_propose`, `http`, `impact`, `inspect_image`,
`java`, `kill_shell`, `list_files`, `lsp_complete`, `lsp_diagnostics`,
`lsp_goto_def`, `lsp_refs`, `lsp_rename`, `nb_edit`, `nb_read`, `ollama`,
`openocd`, `perf`, `picotool`, `plugins`, `read_file`, `replace_in_file`,
`schema`, `search_code`, `secret`, `stty`, `symbol_search`, `task`,
`time_travel`, `time_travel_apply`, `uv`, `voice_transcribe`, `wasmer`,
`wasmtime`, `web_fetch`, `web_search`, `workerd`, `workspace_add`,
`workspace_list`, `workspace_remove`, `write_file`, `xcodebuild`.

Notes:

- `read_file`, `write_file`, `append_to_file`, `replace_in_file`,
  `list_files`, `search_code` are old aliases/names. If old prompts or saved
  sessions use them, they need explicit aliases in the new tool host.
- `http`/`web_fetch` have a network primitive in `http.rt`, but no tool wrapper.
- `git` is reachable through `bash` for read-only shapes; it is not a tool.
- The old tool catalogue is dynamic for MCP servers and plugins; those dynamic
  names are not in the 75 static names.
- The old 30 toolchain tools (language/build/debug/flash tools) are all absent.

## 4. Agent loop

| Behaviour | Current | Status |
|---|---|---|
| Bounded ReAct loop with strict JSON | yes | Ported |
| Tool menu in the system prompt | yes | Partial: no menu compaction |
| One repair ask | yes | Ported |
| Truncation retry with doubled budget | yes | Ported |
| Unknown tool as an observation | yes | Ported |
| Per-tool `maxCalls` | yes | Ported |
| Budget nudges and forced wrap-up | yes | Ported |
| SIGINT cancellation at step boundaries | yes | Partial: no per-request abort and no Esc-in-reply |
| Hooks (`onStep`, `onUsage`, route) | no | Missing |
| Plan → focused turn → verify | plan primitives only | Partial |
| Subagents, personas, batches | no | Missing |
| Supervisor | no | Missing |
| Streaming answer and thinking events | no | Missing |
| Narration line before each step | no | Missing |
| Model-limit save/countdown/auto-resume | no | Missing |
| Message queue with edit/remove | no | Missing |
| Context compaction | no | Missing |
| Retry a dead turn | no | Missing |
| Parallel tool/agent execution | no | Missing |

## 5. Brain, models and network

| Behaviour | Current | Status |
|---|---|---|
| Ordered gateway failover | yes | Ported |
| Circuit breaker | yes | Ported |
| Rate-limit parking with Retry-After | yes | Ported |
| Bounded round trips | yes | Ported |
| OpenAI-compatible shape | yes | Ported |
| Ollama native response shape | yes | Ported |
| Usage extraction and attempt telemetry | yes | Ported |
| HTTPS through `buddy-net` | yes | Ported via Rust sidecar |
| SSE event parser | yes | Partial: parser only, no streaming loop |
| DuckAI gateway | no | Missing |
| Provider registry, auth and key management | no | Missing |
| Model catalogue and selection | no | Missing |
| Discovery of public free models | no | Missing |
| Routing memory and second provider layer | no | Missing |
| Roles, effort presets and model limits | no | Missing |
| `stream-json` / editor event output | no | Missing |
| Mid-request abort | no | Missing |

## 6. TUI and presentation

The old TUI is described in `buddy-js/README.md` §The TUI. The current Rattle
binary renders a basic line-oriented REPL.

| Feature | Current | Status |
|---|---|---|
| Figlet “Buddy” startup mark | plain text banner | Missing (new design) |
| Tagline, version, model/folder/mode block | no | Missing |
| Static transcript region plus dynamic composer | no | Missing |
| One-writer frame renderer, resize reflow | no | Missing |
| Themes: default, Tokyo Night, Catppuccin Mocha, Rose Pine | no | Missing |
| Truecolor, 256-color, NO_COLOR and narrow fallbacks | no | Missing |
| Streaming answer as it arrives | no | Missing |
| Dim thinking, then fold | no | Missing |
| Narration line, toggleable | no | Missing |
| Tool spinner, result line, colored diff | no | Missing |
| Todo list with progress | plan summary only | Partial/Missing |
| Context meter and token count | cost ledger only | Partial |
| Esc stops reply and keeps text | no | Missing |
| Scroll-up stays put | no | Missing |
| Approval panel, Enter/y/a/n/e and risky-command rule | text `[y/N]` only | Partial/Missing |
| Startup Enter debounce | no | Missing |
| Message queue edit/remove | no | Missing |
| `/` menu, `@` file picker, `!` shell | basic `/` and `!`; no picker | Partial/Missing |
| Undo only Buddy's changes | no | Missing |
| Terminal title status | no | Missing |
| Model-limit panel | no | Missing |
| Markdown, vim keys, CJK, multiline, long-line wrapping | no | Missing |
| Old keyboard shortcuts (`Ctrl+O`, `Ctrl+R`, `Shift+Tab`, double Esc) | no | Missing |

## 7. Safety, approval and persistence

| Behaviour | Current | Status |
|---|---|---|
| Tool-spec permission grammar | yes | Ported |
| Shell globs, deny wins, defaults, domains | yes | Ported |
| Shell hard rejects and allowlist | yes | Ported, stricter than old |
| Timeout, output cap, scrubbed env | yes | Ported |
| Approval prompt with diff preview | arguments only | Partial |
| Always/session approval | no | Missing |
| “No, and tell Buddy why” | no | Missing |
| Risky command requires explicit `y` | no | Missing |
| Full reply arrives before tool execution | protocol-level parse | Partial: not a TUI gate |
| Strip terminal control codes from model/tool text | no | Missing |
| Checkpoints and rewind | no | Missing |
| Undo only Buddy changes | no | Missing |
| Sandbox and isolated workers | no | Missing |
| Audit trail and hooks | no | Missing |
| Session JSONL, resume, export, import | no | Missing |
| Replay, retrace, time travel | no | Missing |
| Project memory and harness | yes | Partial: memory/harness, no lessons/output styles |
| Repo map | yes | Partial: declaration order and cwd-only environment |
| Config merge (user + project) | one `buddy.config.json` | Partial |

## 8. Integrations and persistence breadth

| Family | Old features | Current status |
|---|---|---|
| GitHub/GitLab | `gh`, `ghapi`, `gitlab`, PR review, issue fix, dep audit, triage, release notes, CI, PR comments | Missing |
| Git/worktree | git read/write tools, worktree isolation, branch/fork | Missing (read-only `bash` shapes only) |
| Background jobs | `bash_bg`, `bash_output`, `kill_shell`, detached turns, task attach | Missing |
| LSP | completion, diagnostics, goto, references, rename, symbols | Missing |
| MCP | client, HTTP bridge, stdio server, plugins | Missing |
| Browser/computer | Playwright adapter, screenshots, click/type/key | Missing |
| Web | search, fetch, docs, schema/OpenAPI/GraphQL | Missing as tools |
| Cloud/containers/db | AWS/GCP/Azure, Docker/Podman, SQLite | Missing |
| Notebook/vision/voice | notebook cells, image inspection, speech-to-text | Missing |
| Scheduling/service | goals, serve, channels, telemetry, event log | Missing |
| Sessions/context | sessions, resume, rename, fork, share, branch, compact, rewind | Missing |
| Skills/plugins/toolsmith | full skills catalogue, plugins, user tools, custom commands | Partial/Missing |
| Desktop | PWA, launcher, service worker | Missing |

## 9. Summary

| Area | Ported | Partial | Missing |
|---|---:|---:|---:|
| CLI command families | 5 | 4 | 25 |
| REPL slash commands (old 69) | 5 | 5 | 59 |
| Static tools (old 75 + `say`) | 11 | 3 | 62 |
| Agent loop | 6 | 3 | 10 |
| Brain/network | 8 | 1 | 8 |
| TUI | 0 | 4 | 18 |
| Safety/persistence | 4 | 5 | 10 |
| Integrations | 0 | 2 | 12 families |

The current Rattle version is a working, tested **core prototype** with 14
tools. It is not yet feature-equivalent to `pre-rattle`; the largest missing
areas are the TUI, sessions/controls, integrations and the old tool families.
