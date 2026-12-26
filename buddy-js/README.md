# Buddy Code — JavaScript reference

**A keyless, zero-dependency coding agent for your terminal.** It plans, reads, edits, runs tests, searches the web, and verifies its own work — with no API key and no monthly bill. Built by [Lewis](https://github.com/lewiseinstein15-Tech). This is the **JavaScript reference** implementation, version **0.78.0**, used as the behavioural oracle for the Rattle port.

Buddy Code is the terminal surface of **Engineer Buddy**: a Claude Code-style agent whose brain is a failover chain of free, keyless model gateways. The engine is plain Node.js — the standard library is the only dependency.

## Install

Requires Node.js **>= 20** and `git`. No `npm install`, no account, no key.

### macOS / Linux

```bash
git clone https://github.com/lewiseinstein15-Tech/engineer-buddy.git
cd engineer-buddy/reference
node src/index.js doctor     # prove the keyless brain chain works
node src/index.js doctor --brain   # local gateway budget, no network
node src/index.js            # start a session
npm link                     # optional: `buddy` on PATH
```

### Windows 10 / 11 (CI-tested)

Windows is a first-class target: the full suite runs on `windows-latest` on every push, next to the Ubuntu leg. Use Windows Terminal or PowerShell 7 for the best ANSI rendering.

```powershell
git clone https://github.com/lewiseinstein15-Tech/engineer-buddy.git
cd engineer-buddy/reference
node src/index.js doctor
node src/index.js
npm link
```

Honest absences: voice dictation (`Ctrl+G`) needs a recorder that is not a standard Windows fixture, and the native filesystem sandbox is Linux (`bwrap`) or macOS (`sandbox-exec`) only. Windows falls back to an empty `HOME` with no kernel boundary and says so in `/sandbox` and `doctor`. Shell policy is identical on every OS, and every project keeps its state in `.buddy/` at the repo root — no registry writes.

## What it does

Type a task in the composer and press Enter. Buddy plans it with a todo list, explores the repo, edits files with a diff preview, runs the tests, and reports what it changed and what it verified.

| Area | What ships |
|---|---|
| **Build loop** | todo plans with dependency checks, file reads/searches, `fs_write`/`fs_replace`/`multi_edit`, tests, shell commands, checkpoints and `/rewind` |
| **Research** | keyless `web_search` + `web_fetch`, official docs through `/docs`, repo maps and a symbol index |
| **Delegation** | `task` sub-agents with their own context, tool allowlists and step budgets; parallel dispatch |
| **Integrations** | MCP client (stdio + HTTP), MCP server mode, LSP diagnostics, GitHub/GitLab PR tools, Jupyter notebooks, computer-use tools |
| **Workflow** | sessions, resume, branch/fork/share, plan mode, hooks, permission rules, audit log, background shells, goals and workspace watching |
| **Interfaces** | the TUI, headless `buddy -p` with `text`/`json`/`stream-json`, and an optional desktop app |

The agent is not a chat wrapper. It is a bounded ReAct loop with an approval gate, a checkpoint store, and a test tool that parses real verdicts. A refused or failed step is reported honestly; it is never dressed up as success.

## Current JavaScript reference tests

![JavaScript reference version 0.78.0 and current test counts](docs/screenshots/js-tests.png)

The old screenshots in this directory showed 0.64.1 and were removed. Current
Rattle and buddy-net screenshots are in the
[root README](../README.md#screenshots).

The current suite is **1,889 tests: 1,878 pass, 0 fail, 11 environment skips**. Counts in older release notes below are historical.

## What changed in 0.78.0

This release clears the deferred tails in one batch instead of shipping them one at a time.

- **Repo map ranking.** Map lines now carry a use count and sort by it, so the most-referenced declarations survive the budget first. Signatures from 0.77.0 stay.
- **Statusline scripts.** `/statusline script:<command>` runs the command on every render, with a 2s timeout, a clean environment and ANSI/control bytes stripped to one line. The template form remains the default.
- **Session-scoped diff.** `/diff session` colours hunks and refuses to blame files this session never touched; an empty scoped diff says "no diff in the N files" instead of printing the whole repo.
- **HTTP cookie jar.** The `http` tool accepts `"cookies": true` to keep a host/path-scoped jar across calls. Cookies are off by default, secure cookies only travel over https, and the jar is bounded per host and overall.
- **Coverage without an install.** The `test` tool now detects a project-local `c8`/`nyc`, falls back to Node's built-in coverage, and parses `pytest-cov` and `go test -cover`. No new dependency.
- **LSP completions and rename.** `lsp_complete` returns compiler-grade completions; `lsp_rename` previews the workspace edit by default and writes it through the normal checkpointed file writer when `"apply": true`.
- **Image cards carry dimensions.** `@shot.png` attachment cards now include the PNG/GIF/JPEG/WebP width and height, read from the header without decoding the image.
- **Optional gist sharing.** `/share gist [title]` uploads the HTML transcript as a secret GitHub gist when `GITHUB_TOKEN` is set; the default `/share` stays local and keyless, and a missing token is a clear message, not a failed turn.
- **Measured context bar.** `/context` now uses the gateway-reported tokens-per-character ratio once a gateway reports usage, and lists configured gateway windows. It falls back to the honest chars÷4 estimate before that.
- **Opt-in type gate.** `chat.typeCheckEdits: true` asks the language server about the proposed `fs_write` content and refuses a new severity-1 error before the file changes. It is off by default; no server means no gate.
- **Tests.** 1,889 total · 1,878 pass · 0 fail · 11 environment skips. No new runtime dependencies.

## What changed in 0.77.0

- **Repo map signatures.** Map lines now carry the declaration shape instead of bare names: `buildRoutingConfig(config = {}, root = process.cwd(), effortRef = null)` and `top_level()` tell the model what to pass, while constants and classes stay compact (`AUTO_COMPACT_AT`, `Widget`). Language keywords and bodies are trimmed, every signature is capped, and a budget too small for one full line still shows a truncated first file instead of an empty map.
- **Tests.** 1,830 total · 1,821 pass · 0 fail · 9 environment skips. Coverage pins JavaScript, Python, Go and Rust signatures, the build path, and the tiny-budget fallback.

## What changed in 0.76.0

- **Conversation rewind.** Before each turn Buddy captures the live history as an in-memory conversation point. `/rewind` now lists both file checkpoints and conversation points; `/rewind conv 1` returns to before the latest turn, while `/rewind 1` still restores files. The two are independent: conversation rewind does not touch files, and file rewind does not touch the conversation. Points are bounded to the last 20 turns and disappear when the process exits; saved transcripts are untouched.
- **Tests.** 1,829 total · 1,820 pass · 0 fail · 9 environment skips. Coverage pins the restore API and the existing file-checkpoint path; a live check confirms `/rewind` and `/rewind conv` render without a turn.

## What changed in 0.75.0

- **Custom compaction instructions.** `/compact <instructions>` now tells the summarizer what to keep for this one compaction (for example: "keep the API names and the failing test"). A standing `chat.compactInstructions` in `.buddy/settings.json` applies to auto-compaction too; the one-off form replaces it for that run.
- **Tests.** 1,828 total · 1,819 pass · 0 fail · 9 environment skips. Coverage pins the standing instruction, the one-off override, and the summary prompt.

## What changed in 0.74.0

- **Delegated work is now counted.** Sub-agent brain calls go straight to the router, outside the main chat loop, so `/cost`, `/stats` and the per-task ledger used to under-report every `task` run. The task tool now taps each child call into the chat ledger and keeps a per-agent breakdown; `/stats` and `/cost` show a `sub-agents` line with calls and tokens.
- **Tests.** 1,827 total · 1,818 pass · 0 fail · 9 environment skips. Coverage pins the task-tool usage tap and the chat ledger's external-usage path.

## What changed in 0.73.0

- **Custom slash commands in the composer palette.** `.buddy/commands/*.md` and `~/.buddy/commands/*.md` now appear alongside the built-ins when you type `/`; the list is rebuilt on demand, so a command dropped in mid-session shows up without a restart. Built-in names still win, and the description comes from frontmatter.
- **Tests.** 1,825 total · 1,816 pass · 0 fail · 9 environment skips. A new test pins project commands in the palette and built-in collision handling.

## What changed in 0.72.0

- **`@` file completion in the composer.** Typing `@` now opens a fuzzy file list above the input; ↑/↓ selects and Tab accepts. The list only offers paths that `expandMentions` could actually attach — secrets, agent-denied paths and dot-directories stay out — and the walk is cached for five seconds so typing does not re-scan the tree on every repaint.
- **Tests.** 1,824 total · 1,815 pass · 0 fail · 9 environment skips. Completion is covered for ranking, prefix matching, secret exclusion and the empty-result case.

## What changed in 0.71.1

- **Composer stays visible on narrow terminals.** The input frame now scales down to 12 columns instead of assuming 20, and each input row is clipped before padding so the closing `│` survives. Before this, a terminal at 12–19 columns reflowed the box across extra rows and the right border could be eaten by the final truncation; the caret still parked inside the prompt row. A width-only resize now repaints the shorter new frame at the bottom of the reflowed region instead of jumping to the top with blank rows below. The regression matrix now covers 12, 15 and 18 columns alongside the existing widths, and a renderer test pins the bottom-anchored shrink.
- **Tests.** 1,823 total · 1,814 pass · 0 fail · 9 environment skips. The new renderer test pins the bottom-anchored width shrink; the inputbox matrix adds 12, 15 and 18 columns.

## What changed in 0.71.0

This release turns `/sandbox` from a network-namespace toggle into a real boundary where the operating system supports one.

- **Bubblewrap is the Linux backend.** `bwrap` gets a read-only host, a writable workspace and extra roots bound by mode, a hidden host `HOME`, empty `/tmp`, no network, separate PID/IPC/UTS/cgroup namespaces, dropped capabilities and a fresh session. The old `unshare -rn` remains an honest fallback: network only, filesystem writes reported as **not** confined.
- **macOS gets `sandbox-exec`.** A generated SBPL profile denies network and writes outside the workspace, mounted roots, sandbox `HOME` and OS temp dirs; common credential directories (`.ssh`, `.aws`, `.gnupg`, `.kube`, `.docker`, `.config/gcloud`) are read-denied unless they sit inside the workspace.
- **Safe by default when a backend exists.** With no saved setting, a machine that can run `bwrap` or `sandbox-exec` starts in `workspace-write`; an explicit `/sandbox off` is still honoured. A machine with no backend stays off and says why.
- **No secret inheritance.** Sandboxed `test` runs and user tools now use the same `PATH`/`HOME`/locale allowlist as `bash`, instead of inheriting the parent's full environment.
- **Honest Windows.** There is no dependency-free native filesystem sandbox on Windows yet; `/sandbox`, `doctor` and the runtime manifest report `home-only`, never a false claim of isolation. The documented container profile is the strong option there.
- **Tests.** The suite is **1,822 pass · 0 fail · 9 environment skips**, including bwrap command shape, macOS profile generation, backend selection, and an env-scrub regression for sandboxed test runs.

## What changed in 0.70.0

This release makes the brain honest about its own budget and makes a failed run resumable.

- **Local budget dashboard.** `buddy doctor --brain` shows every gateway’s observed rpm/rph/rpd use, remaining documented room, circuit state and last error without making a network call. `doctor --json` now carries the same `brain` rows for scripts. A 429 always outranks the local counter: the dashboard never claims a parked gateway is ready.
- **Gateway alias repair.** Pollinations rotates free model names faster than its catalogue. Every historical spelling (`openai-fast`, `openai/gpt-6-luna:classic`, `gpt-6-luna-classic`) now normalizes to the live `openai` Classic model, so a stale catalogue row cannot turn a healthy gateway into a `400`.
- **Multi-line paste.** Bracketed paste now keeps line breaks as a multi-line draft instead of flattening a pasted code block into one line. A paste never submits; only Enter does.
- **Resumable benchmark.** `buddy benchmark --resume` loads the latest scorecard, reuses PASS rows, copies their evidence into the new benchmark directory (so the evidence audit stays contained), and reruns only SKIP/FAIL dimensions. `--from DIR` picks a specific prior run; `--rerun` forces every selected dimension again.
- **Tests.** The suite is now **1,804 pass · 0 fail · 8 skip**, including budget/429, alias normalization, multiline paste and resume/evidence-copy regressions.

## What changed in 0.69.9

This release is a correctness and efficiency pass, not a rewrite.

- **Composer visibility fix.** The input frame now leaves the final terminal column free, so an exact-width row cannot put the terminal into wrap-pending and steal a screen row from the erase math. The hardware caret is clamped to an input row between the prompt and the right border at every width, and an empty draft parks it at the prompt instead of after the placeholder. Regression coverage runs 13 terminal widths × 5 draft shapes and asserts the caret is inside the box and the right border survives. Resize reflow also counts a pending wrap, so shrinking onto an old full-width row cannot erase the wrong number of rows.
- **Smaller tool prompt.** The 50-tool system prompt fell from **28,863 to 14,080 characters** (about 7,216 → 3,520 tokens) by keeping core tool signatures verbatim and clipping the long tail. That keeps the prompt inside the 16,000-character free-tier limit and leaves room for the conversation.
- **Honest gateway window.** Pollinations' default window is now 4,000 tokens, matching its real 16k-character Classic API ceiling. The router skips it instead of spending a round-trip on a guaranteed `413`.
- **Benchmark that finishes.** The one-shot runner retries transient gateway failures, and the live build exercise uses the explicit `--yolo` policy it needs. Before this pass the contract reported 4/6 with two harness refusals; it now reports **7/7**.
- **Faster CI.** `--test-force-exit` cut the suite wall time from **81.6s to 20.5s** with the same 1,796 passes and 8 environment skips.

| Metric | Before this pass | 0.69.9 |
|---|---|---|
| Contract benchmark | 4/6 scored | **7/7** |
| 50-tool system prompt | 28,863 chars | **14,080 chars** |
| Test suite wall time | 81.6s | **20.5s** |
| Test results | 0 failures | **1,796 pass · 0 fail · 8 skip** |
| Free-tier prompt fit | `413` once history grew | **inside the 16k ceiling** |

## The TUI

The terminal layer is a small renderer, not a readline prompt:

- a **static region** for replies, tool cards and command output;
- a **dynamic region** at the bottom for the rounded composer, status and footer;
- one writer owns the cursor, and every frame is rebuilt from state (`state → layoutFrame() → renderer.render()`);
- the renderer erases exactly the wrapped screen rows the previous frame occupied, so the composer cannot ghost, duplicate or scroll away;
- resize events force a reflow-aware repaint;
- `NO_COLOR`, CJK width, multi-line drafts and long wrapped rows are handled explicitly.

Keyboard basics:

| Key | Action |
|---|---|
| `Enter` | submit the task |
| `\` at end of line | continue on a new line |
| `/` | command palette (`/help` lists everything) |
| `!cmd` | run a shell command yourself |
| `#note` | remember something in project memory |
| `Ctrl+C` | interrupt a turn; twice quits |
| `Ctrl+O` | expand/collapse the live transcript |
| `Ctrl+R` | open the session transcript viewer |
| `Shift+Tab` | cycle normal → auto-accept → plan mode |
| `double Esc` | open the checkpoint rewind menu |

## The keyless brain

`buddy doctor` probes the chain: **blockrun → kilo → llm7 → pollinations → duckai**. The router fails over on errors and rate limits, records usage locally, and opens a circuit breaker for a gateway that keeps failing. When every gateway is down, the error says so and names the wait; it never invents an answer.

```bash
buddy doctor          # human table + workspace checks
buddy doctor --json   # the same facts for scripts
buddy gateways        # probe from inside a session
```

There is no key to leak because there is no key. Free tiers have quotas and may use prompts under their own terms; `/provider <id>` shows the privacy note before you send sensitive work. Paid or self-hosted providers can be configured explicitly, but they are never required.

## Safety

Autonomy is bounded by construction:

- **Approval gates** show a unified diff before a write and ask `[y]es / [n]o / [a]lways`; `--yolo` is an explicit opt-in, and `--safe` denies risky tools.
- **Shell policy** refuses destructive commands before spawn and runs with a workspace-confined cwd.
- **Permission rules** (`Bash(git *)`, `fs_write(docs/**)`, `WebFetch(domain:github.com)`) are evaluated deny → allow → default; a deny cannot be flipped by `/yolo`.
- **Checkpoints** snapshot every file before an edit; `/rewind` restores one step at a time. Conversation points are captured before each turn; `/rewind conv 1` returns to before the latest turn.
- **Hooks** are machine law: a `PreToolUse` hook can block a tool with exit 2, even when the model asks.
- **Audit** appends every tool call and verdict to `.buddy/audit.jsonl`.
- **Secrets stay out of prompts and logs**; external/MCP tools are risk-floored at High.

## The harness you own

Buddy's behavior lives in `.buddy/harness/` as editable markdown:

```text
.buddy/harness/
  systemprompt.md      who Buddy is
  guardrails.md        hard limits
  MEMORY.md            durable project memory
  tool_guidance.md     how to use the tools
  skills/<name>/SKILL.md
```

`buddy init` scaffolds it. `/learn` reflects on a finished task and proposes at most one harness edit, with validation, backups and a safe `KEEP_BASE` fallback. Lessons are recalled by topic in later sessions.

## Headless and automation

```bash
buddy -p "fix the failing login test and run the suite"
cat task.md | buddy -p
buddy -p "now add tests" -c          # continue the newest session
buddy -p "review this diff" -o json  # one result object
buddy run-auto "fix the tests"       # plan until done, verify every item
```

`-o stream-json` emits one JSON event per step for editors, CI and the desktop app. Exit codes are stable: `0` success, `1` no reply, `2` usage.

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Inference and providers](docs/INFERENCE.md)
- [Production readiness](docs/production-readiness.md)
- [Intelligence upgrade notes](docs/intelligence-upgrade.md)
- [Desktop app](desktop/README.md)
- [Contributor checklist](CHECKLIST.md)

## License

MIT. Created and maintained by [Lewis](https://github.com/lewiseinstein15-Tech).

## Rattle port

This repository also holds **Buddy Rattle**: a from-scratch reimplementation of
the same agent in [Rattle](https://github.com/anthropics/rattle), a Rust-like
dependently-typed language, with a proof for every function of the ported crate.

- [README.rattle.md](README.rattle.md) — what the port is, how to build it, what is proved
- [docs/06-verification.md](docs/06-verification.md) — what the prover checked, and what it did not
- [docs/08-benchmarks.md](docs/08-benchmarks.md) — original against Rattle, measured
- [docs/10-limitations.md](docs/10-limitations.md) — what is still missing

The original JavaScript implementation above is unchanged and remains the
production implementation. The Rattle tree lives beside it — `rattle/` (sources,
specs, proofs), `scripts/` (build, prove, test), `tests/*.mjs` (CLI, end-to-end,
approval and signal suites), `bench/`, and `docs/0*-*.md` — and `original/` holds
a byte-identical snapshot of this implementation at upstream `d69162f` (v0.78.0).

What is proved, in one line: all 23 modules of the ported crate, and one
whole-crate theorem written by `scripts/rattle-prove.sh --theorem`. What is not:
an *executable verdict*, because a verdict also links the theorems of the seven
library crates below and names the six foreign declarations in `os.rt` as axioms
(`docs/06-verification.md` §5.3). The port's config is `buddy.config.rattle.json`.
