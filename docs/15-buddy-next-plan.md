# Buddy-next TUI and parity plan

Status: **M2 layout move completed. M3 has not started.**
The owner approved points 1-6 and M2 was applied. This document is the answer
to work-order steps 1 and 2; its remaining milestones are not yet implemented.

Baseline: branch `tui-improvements`, updated from `main` at `b12e138`. The
approved design is `docs/design/Buddy TUI design.pdf`; the audit is in
`docs/14-pre-rattle-audit.md`.

## 1. Fixed decisions

These are the decisions carried from the owner's brief and the approved design:

- The target is the same Buddy as `pre-rattle` (`v0.78.0`), not a smaller
  agent. Missing features are tracked, not silently dropped.
- `buddy-js/` is the old JavaScript implementation. It gets bug fixes only.
- `buddy-next/` is the Rust + Rattle implementation. It starts at `0.5.0`.
- `compare/` holds real tasks, the runner, benchmark inputs and results.
- `buddy-next` is **not** the default until it matches the old Buddy and the
  owner approves.
- Rust owns the TUI, streaming/network, and tool execution. Rattle owns agent
  logic, permissions, reply parsing and checks.
- Real terminal captures, real test results and measured benchmarks are
  required. Nothing is reported as verified unless the verification actually
  ran.

## 2. Target repository layout

```text
buddy-js/                       old JavaScript Buddy (0.78.0, bug-fix only)
  src/  test/  docs/  skills/  desktop/  package.json

buddy-next/
  rattle/
    core/src/*.rt               agent state machine, protocol, permissions,
                                reply parsing, planning, token accounting
    proofs/  specs/             contracts and proofs for the Rattle core
  rust/
    buddy-tui/                  terminal UI, input, themes, renderer
    buddy-net/                  TLS/HTTP/SSE transport (current net/)
    buddy-tools/                fs, shell, git, LSP/MCP adapters, checkpoints
    buddy-host/                 process/link, session store, approval bridge
  scripts/                      Rattle build/test/prove + Rust build/test
  docs/                         build, link protocol, verification

compare/
  tasks/                        the same real tasks for both implementations
  runner/                       task runner and result normaliser
  bench/                        microbenchmarks and startup/memory workload
  results/                      committed summaries, not raw secrets

docs/                           product docs, screenshots, audit, plan
.github/                        CI, using the new paths
```

### Move map

| Current | Target | Rule |
|---|---|---|
| `reference/` | `buddy-js/` | `git mv`; keep package version and tests; no behavioural edits |
| `core/` | `buddy-next/rattle/core/` | `git mv`; keep proofs/specs with the core |
| `net/` | `buddy-next/rust/buddy-net/` | `git mv`; keep Cargo.lock |
| `scripts/rattle-*` | `buddy-next/scripts/` | Update all callers |
| `scripts/net-*`, `scripts/core-net-test.sh` | `buddy-next/scripts/` | Update all callers |
| `scripts/rustc-check.sh` | `buddy-next/scripts/` | Keep as type-check mirror |
| `tests/` | `compare/runner/` + `compare/tests/` | Cross-implementation tests |
| `bench/` | `compare/bench/` | Keep old JS/Rattle comparison scripts |
| new | `buddy-next/rust/buddy-tui/`, `buddy-tools/`, `buddy-host/` | New Rust code |
| new | `compare/tasks/`, `compare/results/` | Real-task and result data |

`Buddy TUI design.pdf` is now at `docs/design/Buddy TUI design.pdf`.

## 3. The Rust--Rattle link

### 3.1 Recommended link: a versioned JSONL process boundary

The first implementation links the two languages through a child process, not
through a C ABI:

```text
+---------------------------- buddy-next Rust host ----------------------------+
|  buddy-tui: raw terminal, themes, figlet, composer, transcript, title       |
|  buddy-net: HTTPS, certificate checks, SSE, streaming chunks                |
|  buddy-tools: fs, bash/PTY, git, LSP/MCP adapters, checkpoints, undo        |
|  buddy-host: approvals, session store, queue, model-limit state             |
+------------------------------+----------------------------------------------+
                               | NDJSON on stdin/stdout, protocol v1
                               | no terminal escape sequences on this pipe
+------------------------------v----------------------------------------------+
|  Rattle core:                                                               |
|    ReAct state machine - system prompt/harness - tool schema                |
|    reply parser and validation - policy/permission decision                  |
|    plan/todo - context and token accounting - repair/truncation rules       |
+-----------------------------------------------------------------------------+
```

The Rattle process never opens a socket, starts a shell or writes a file. It
sends requests. The Rust host owns all side effects and all presentation.

Why this link first:

- Rattle has no `std::process`, TLS or full streaming stack. Rust supplies all
  three without adding axioms to the Rattle core.
- The boundary is one small protocol, so each side can be tested alone.
- A crash or panic in the experimental Rattle compiler/process cannot take the
  TUI down; the host can report it and preserve the draft.
- Rattle can still be built as a standalone binary for its tests and proofs.
- Rattle does support `#[unsafe(no_mangle)] pub extern "C"` exports. A C ABI
  embedding is a possible later optimisation, but it is not the first link:
  it would put the Rattle runtime, allocator and panic behaviour inside the
  Rust process and make the boundary harder to test. The protocol stays the
  same if an ABI link is evaluated later.

### 3.2 Protocol v1

Every line is one JSON object. The host rejects unknown event types and
malformed lines; neither side parses terminal output to recover state.

Host to Rattle:

| Event | Meaning |
|---|---|
| `start` | workspace, model, mode, version, theme-independent capabilities |
| `user` | one user task with a stable message id |
| `model_response` | the complete model text, finish reason and usage after streaming ends |
| `approval` | `once`, `session`, `no`, or `no_with_reason` for one request id |
| `tool_result` | structured result from the host tool, including error and diff |
| `cancel` | Esc or Ctrl+C for the active turn; Rattle decides the safe step boundary |
| `control` | `undo`, `resume`, `context`, `compact`, `model`, `queue_edit` |

Rattle to host:

| Event | Meaning |
|---|---|
| `ready` | protocol version and Rattle build/version |
| `model_request` | messages, tool menu and budget; the host performs the network call |
| `narration` | one optional line before a step; the host can suppress it |
| `tool_request` | validated tool name and arguments, only after a complete reply |
| `approval_request` | tool, risk, diff and policy verdict for the host to display |
| `todo` | plan items and state for the progress panel |
| `context` | context used/limit and token count |
| `limit` | provider quota/reset facts; no bypass |
| `final` | final text, usage and completion state |
| `error` | bounded error code and user-facing message |

The host also emits `model_delta` internally to the TUI while the HTTPS stream
is arriving. Those deltas are display-only. They are not tool authority.

### 3.3 One turn, end to end

1. The TUI accepts a task, queues it if a turn is active, and sends `user`.
2. Rattle assembles the prompt and sends `model_request`.
3. Rust sends the request through `buddy-net`, displays SSE deltas as they
   arrive, and keeps the complete text. Thinking text is forwarded only when
   the provider actually sent it.
4. When the stream is complete, Rust sends one `model_response`.
5. Rattle parses and checks the complete reply. A malformed reply goes through
   the bounded repair path. No tool can be requested from a partial stream.
6. If the reply is a tool call, Rattle sends `approval_request` and then a
   validated `tool_request`. The host renders the diff, handles the keys
   (Enter once, `y`, `a`, `n`, `e`) and ignores Enter during the short debounce.
7. Rust executes the tool. Mutating tools checkpoint first. Rust returns
   `tool_result` and a sanitized observation.
8. Rattle continues the loop. The TUI renders narration, tool lines, diffs,
   todo state, context meter and token count from events.
9. `final` ends the turn. The host stores the session; the queue advances.

### 3.4 Ownership table

| Concern | Owner | Reason |
|---|---|---|
| Terminal, keys, layout, themes | Rust | terminal I/O and rendering |
| Figlet/wordmark, truecolor/NO_COLOR/narrow fallbacks | Rust | presentation |
| HTTPS, TLS, SSE, retry/rate-limit transport facts | Rust | network stack |
| Filesystem, shell/PTY, git, LSP/MCP, browser/computer | Rust | side effects and external processes |
| Checkpoints, undo, file ownership | Rust | knows every mutation |
| Session store, queue, model-limit timer | Rust | durable host state |
| ReAct loop, prompt assembly, tool schema | Rattle | agent logic |
| Permission policy and risk decisions | Rattle | checked, testable logic |
| Reply parsing, validation, repair | Rattle | checked parser |
| Todo/plan ordering and progress | Rattle | pure planning |
| Token/context accounting | Rattle | pure accounting |
| Approval presentation | Rust | human UI; Rattle supplies the decision request |
| Control-code removal | Rust boundary | sanitize before display/storage |
| Formal contracts for core | Rattle | proofs stay in `core/proofs` |

### 3.5 No new axioms

The process boundary adds no `extern "C"` declaration to the Rattle core. The
target is to remove the old shell/network boundary from the Rattle side once
the Rust tool host owns it. If that removal is complete, the core can be
checked for an executable verdict; until that verdict actually passes, the
binary remains marked unproved. It is not enough that a module proof passes.

## 4. Approved TUI specification

The design PDF is the visual authority. The implementation maps it as follows:

| Requirement | Owner and implementation |
|---|---|
| Figlet "big" `Buddy` in white | Rust, embedded glyph table; no external figlet binary |
| "Let's ship it.", "Your terminal buddy.", version beside it | Rust startup renderer |
| Background `#050807`, text `#e8eaed`, accent `#22e55a`, errors `#ff6b6b` | Rust theme data |
| Tokyo Night, Catppuccin Mocha, Rose Pine | Rust theme data; selectable with `/theme` |
| Use terminal font; no font download | Rust ANSI renderer |
| `NO_COLOR`, no truecolor and narrow fallbacks | Rust capability probe and layout |
| Stream answer as it arrives | Rust SSE + display deltas |
| Thinking only if the model sent it; dim and fold | Rust; Rattle receives only the final text |
| One narration line per step, toggleable | Rattle event; Rust toggle |
| Tool spinner, result, colored diff | Rust tool cards and diff renderer |
| Todo list with progress | Rattle `todo` events; Rust panel |
| Context meter and token count | Rattle `context` events; Rust footer |
| Esc stops a reply and keeps text | Rust cancellation + Rattle step-boundary decision |
| Scroll-up must not jump to bottom | Rust owns scroll offset; new output only pins when already at bottom |
| Enter yes once, `y`, `a` session, `n`, `e` reason | Rust approval panel; Rattle policy input |
| Ignore Enter briefly when prompt appears | Rust input debounce before approving |
| Risky commands require `y` | Rattle risk label; Rust refuses Enter/`a` for those |
| Queue with edit/remove | Rust queue; edit and remove keys |
| `/` menu: undo, resume, context, compact, model, help | Rust menu; controls routed to Rattle/host |
| `@` file picker | Rust filesystem index, sends selected paths with task |
| `!` direct shell | Rust tool host, no model |
| Undo restores only Buddy changes | Rust checkpoints and ownership tracking |
| Terminal title shows status | Rust OSC title sequence |
| Model limit: save task, countdown, Enter resume, `m` switch, no bypass | Rust host timer + Rattle state; limits are facts |
| Remove terminal control codes from model/tool text | Rust sanitizer at every boundary |

## 5. Safety and verification

Non-negotiable rules:

- A tool executes only after the full model reply arrives and Rattle has
  validated the structured request.
- The host runs only the exact request Rattle approved, matched by request id.
  It runs that request once; duplicate ids, unknown ids and replayed requests
  are refused. There is no implicit retry of a mutating tool.
- Rattle's policy is the authority for `allow`/`ask`/`deny`; Rust may be
  stricter for host safety but cannot upgrade a denial.
- The Rust tool host checks every path and every symlink target. A path that
  resolves outside the project root is refused, including a symlink that points
  out of the workspace. The check happens at execution time, not only when the
  request is parsed.
- If the Rattle child stops, crashes or closes its pipe, the host runs nothing
  further, shows a clear error, saves the draft, and restores the terminal
  (raw mode, cursor and screen state). No tool request from that turn survives.
- Risky commands (delete, overwrite, force push) require explicit `y`.
- Model and tool text is stripped of terminal control sequences before display
  or storage.
- No new Rattle axioms. Do not weaken existing tests or proofs.
- The Rattle core's module proofs remain separate from the Rust host's tests.
  Rust code is not described as formally verified.
- The executable verdict is reported only if the prover actually produces one.

## 6. Versioning

- `buddy-js` stays at its old version (`0.78.0`), bug fixes only.
- `buddy-next` starts at `0.5.0`.
- Every update raises the version: fix releases `0.5.1`, features `0.6.0`.
- The first complete old-feature match is `1.0.0`.
- The TUI, Rattle core and host protocol share one version string.

## 7. Work order after approval

Each milestone is independently testable. No milestone is merged without owner
approval.

### M0 - branch and baseline (done)

- `tui-improvements` renamed from the screenshot branch and updated from
  `main` at `b12e138`.
- Old screenshot branch refs removed; `tui-improvements` pushed.

### M1 - audit and plan (this document)

- Full old-feature audit in `docs/14-pre-rattle-audit.md`.
- Plan and Rust--Rattle link here.
- **Stop for owner approval.**

### M2 - layout move, no behaviour change (done)

- Apply the move map with `git mv`.
- Update CI paths, build scripts, README and docs.
- Run the old JavaScript suite, Rattle tests/proofs, `buddy-net` tests, e2e and
  CLI-surface tests from the new locations.
- Both binaries must start from the new tree before any feature work.
- Move the design PDF to `docs/design/`.

### M3 - host protocol and split core

- Add `buddy-host` protocol v1 and Rattle event loop.
- Move model execution and side effects to Rust; Rattle sends requests.
- Add protocol tests with malformed/partial replies; prove no tool request is
  emitted before complete validation.
- Keep a fallback standalone Rattle CLI until the host path is stable.

### M4 - TUI shell

- Rust raw-terminal TUI: startup wordmark, metadata, composer, status, figlet,
  themes, fallbacks, scroll ownership.
- Send one simple task end to end through the host protocol.
- Capture a real xterm screenshot.

### M5 - streaming

- SSE transport in Rust; streamed text, thinking only when supplied, folds,
  narration toggle, tool spinner, diff cards, todo progress, context meter,
  token count.
- Esc cancellation and scroll stability tests.
- Capture a real xterm screenshot.

### M6 - approvals, tools and controls

- Move file/shell/git tools to Rust tool host; checkout/undo; all-or-nothing
  multi-edit.
- Approval panel with debounce, once/session/no/reason, risky `y` rule.
- Queue edit/remove, `/` menu, `@` picker, `!` shell, terminal title.
- Model-limit state and countdown, no bypass.
- Capture a real xterm screenshot for approval and queue states.

### M7 - parity sweep

Work through the audit in this order, one subsystem at a time:

1. Sessions/resume/context/compact/undo/model controls.
2. Background shells, LSP, MCP, git/gh integrations.
3. Web/browser/computer/vision/voice and external toolchain families.
4. Goals/serve/channels/telemetry/lessons/skills/plugins.
5. CLI commands and flags that are still missing.
6. Old TUI keyboard shortcuts and markdown/vim behavior.

Every item closes only with a real test or an honest `Not ported` entry with a
reason and owner decision.

### M8 - 1.0.0 gate

- Feature audit has no unexplained missing old feature.
- Old and new suites pass.
- Real screenshots and comparison report exist.
- Owner approves the first full match.

## 8. Tests and benchmarks

- **Functional:** old JS suite, Rattle `#[test]` suite, Rust unit/integration
  tests, cross-implementation task runner, CLI surface and e2e loop.
- **Protocol:** malformed lines, partial model replies, approval races, cancel,
  duplicate ids, child crash and restart.
- **TUI:** raw-terminal key tests, resize, narrow, NO_COLOR, no truecolor,
  scroll position, control-code injection.
- **Safety:** denied tool never executes; partial reply never becomes a tool
  call; risky Enter is ignored; undo does not touch user edits. The host refuses
  duplicate, unknown and replayed request ids; a symlink escape is refused at
  execution time; and a killed Rattle child leaves raw mode, the cursor, the
  screen and the draft restored with no tool executed.
- **Proofs:** run `buddy-next/scripts/rattle-prove.sh --full`; report module and executable
  verdicts separately.
- **Comparison:** identical hardware, model, prompts and task set; measure
  startup, clean/incremental compile, runtime, idle/peak RSS, CPU, tool latency,
  task completion/success, token efficiency, crashes. Report compile speed and
  runtime speed as separate columns.

## 9. Risks and decisions to confirm

1. **Process boundary vs C ABI.** Recommendation: process boundary first. It
   avoids embedding an experimental runtime and is testable; the protocol
   leaves the C ABI option open.
2. **Layout names.** The move map above is the proposed final layout.
3. **Dependencies.** Proposed Rust additions are `crossterm` (terminal),
   `unicode-width` (CJK), `serde`/`serde_json` (protocol); `buddy-net` already
   uses `ureq`/`rustls`/`serde_json`. No runtime npm dependency is added.
4. **Scope of 1.0.** The old integrations are large. The audit lists them;
   confirm that 1.0 means the full list, not only the core coding loop.
5. **Design file.** Confirm moving `Buddy TUI design.pdf` to `docs/design/`
   in the layout move.
6. **Proof target.** Removing the old Rattle process/network boundary may make
   an executable verdict reachable; it will not be claimed until the prover
   produces it.

**M2 is complete. Stop for review before M3.**
