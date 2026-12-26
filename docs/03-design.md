# Buddy Code (Rattle) — Design

This document maps the Node implementation (see `01-audit.md`) onto the Rattle
implementation in `buddy-next/rattle/core/src/`, records the decisions that differ, and states
what is verified and what is not.

## 1. Shape

One crate, one binary. `buddy-next/rattle/core/src/main.rt` is the crate root and declares the
modules; every module is a plain `.rt` file in the Rust dialect.

| Module | LOC | Replaces (Node) | Role |
|---|---:|---|---|
| `json.rt` | 533 | `JSON.parse`/`JSON.stringify` | Total JSON reader/writer |
| `protocol.rt` | 267 | `util.js` `extractJson`, `looksTruncatedJson`, `tryRepairJson` | Recover one step from a reply |
| `policy.rt` | 304 | `permissions.js` | Rule parsing, glob, deny-wins engine |
| `diff.rt` | 378 | `diff.js` + `tools/timetravel.js` apply path | Parse, render, generate, apply diffs |
| `tokens.rt` | 172 | `brain/usage.js` | Reported vs estimated token accounting |
| `plan.rt` | 284 | `tools/planmode.js` todo state | Plan model, readiness, topological order |
| `config.rt` | 329 | `config.js`, `settings.js` | Config load, defaults, env expansion |
| `http.rt` | 344 | `fetch` | HTTP/1.1 client, chunked + SSE parsing |
| `brain.rt` | 466 | `brain/router.js`, `brain/gateways/*` | Gateway trait, OpenAI-compatible client, failover router, breakers |
| `tools.rt` | 475 | `tools/local.js` fs half, `tools/roots.js` | Tool catalog, path scoping, file tools, dispatcher |
| `shell.rt` | 153 | `tools/local.js` `blockedBashReason`/allowlist | Command policy (pure) |
| `spawn.rt` | 251 | `tools/local.js` `runBash` | `pipe`/`fork`/`execve`/`poll`/`waitpid`; five calls via `std::os::linux`, six via `os.rt` |
| `os.rt` | 60 | — | the crate's whole foreign boundary: six `unsafe extern "C"` declarations |
| `agent.rt` | 470 | `agent/agent.js` | Bounded ReAct loop, repair, budget, wrap-up |
| `repl.rt` | 352 | `terminal/repl.js` (core surface) | Session, slash commands, rendering |
| `bench.rt` | 133 | — | In-process microbenchmarks |
| `main.rt` | 201 | `index.js` | CLI |

Total: 5,112 lines, 78 `#[test]` functions.

The Node implementation is 42,716 lines of runtime. The gap is not missing
behaviour in the areas above; it is the breadth of the original: 78 tool names,
~120 slash commands, a TUI renderer, a daemon, workers, an MCP client, a
plugin loader, skills, goals, and a PWA shell. Section 6 and `09-compatibility.md`
state exactly what is and is not ported.

## 2. Data flow

```
main.rt ── Config::load ──► Router (gateways in failover order)
   │                            ▲
   │                            │ chat(messages, max_tokens)
   ▼                            │
repl::Session ──► agent::run ───┘
                    │
                    │ parse_step(reply)
                    ▼
                 Dispatcher ──► policy::decide ──► fs tools | shell::run ──► spawn (libc)
                    │
                    └──► Observation ──► history ──► next turn
```

The loop is the same shape as `agent/agent.js`: system prompt with a tool menu,
then strict JSON steps, an observation appended as a `user` message, budget
nudges at two and one remaining steps, and a forced wrap-up turn.

## 3. Decisions that differ from the Node implementation

1. **No `fetch`.** `http.rt` speaks HTTP/1.1 over `TcpStream` with
   `Connection: close`. Response parsing (status line, headers, `Content-Length`,
   chunked, SSE `data:` lines) is a pure function and is unit-tested without
   sockets. HTTPS is refused with an explicit message: Rattle's library has no
   TLS, and pretending otherwise would be the one thing this port must not do.
2. **No regex.** The rule parser and the glob matcher are hand-written. The glob
   matcher is memoised, so a hostile pattern cannot blow up, and it is total.
3. **`ask` is `deny` in a headless run.** The Node CLI prompts on stdin. A
   one-shot run has no approver, so the dispatcher reports `needs approval` as an
   observation instead of allowing the call. In the REPL the same verdict is
   surfaced for the user.
4. **Shell policy is data, not a spawned probe.** `shell.rt` normalises
   whitespace, rejects metacharacters and destructive verbs, bounds length, then
   matches an allowlist of command shapes. Only after that does `spawn.rt` run
   anything.
5. **Fork discipline.** `spawn.rt` follows the FFI README: the child execs
   immediately and never returns to Rattle code; the parent polls both pipes with
   a deadline and `SIGKILL`s the child on timeout; output is capped.

## 4. Verification plan

Rattle's Rust dialect proves memory safety for the whole crate without
handwritten proofs. That is the baseline guarantee: no out-of-bounds read, no
use-after-free, no double free, no data race, no panic from arithmetic overflow.

Beyond that, the design keeps the security- and correctness-critical logic in
pure functions so a functional contract is a local claim, not a whole-program
one. The planned contracts, in priority order:

| Function | Property | Why it matters |
|---|---|---|
| `json::parse` | `#[total]`, `#[never_panics]` | A hostile model reply must not abort the process |
| `protocol::match_end` | returns an index `<= len` or `None` | Bracket scan cannot index past the buffer |
| `protocol::repair` | output is valid UTF-8 and no longer than input + 0 | Repair cannot amplify a reply |
| `policy::decide` | `deny` implies no `allow` was consulted | The deny-wins ordering is the safety contract |
| `policy::glob_match` | `#[total]` (memoised recursion terminates) | Hostile patterns cannot hang the approval gate |
| `tools::resolve_in_root` | result starts with `root` | No path escapes the workspace |
| `plan::order` | result is a permutation of the item ids, or a `Cycle` | `run-auto` cannot loop forever |
| `diff::apply_hunks` | applying the identity diff returns the input | Time-travel replay is faithful |
| `agent::run` | `steps.len() <= max_steps + 1` | The loop terminates regardless of the model |
| `http::decode_chunked` | output length `<=` sum of declared chunk sizes | A lying length cannot over-read |

Six claims are now in the source and discharged by the prover, none from this
table: `text::ascii_lower`, `ascii_upper`, `tool_key` and `lower_chars`,
`policy::is_ident` and `tokens::estimate_tokens` carry `#[never_panics]`, and
`buddy-next/scripts/rattle-prove.sh` proves all six. The table above
stays a plan: each row needs a functional contract in `specs/Lib.antt`, and
nothing is claimed until `theorem` returns 0 for it. `06-verification.md` §5.1
records what was checked, how a false claim is rejected, and the overflow the
prover found in `estimate_tokens` on the way.

## 5. What is unproved, and why

`spawn` is the crate's only foreign module. It declares:

```rattle
unsafe extern "C" {
    fn pipe(fds: *mut i32) -> i32;
    fn fork() -> i32;
    fn dup2(old: i32, new: i32) -> i32;
    fn close(fd: i32) -> i32;
    fn read(fd: i32, buffer: *mut u8, count: usize) -> isize;
    fn execve(path: *const i8, argv: *const *const i8, envp: *const *const i8) -> i32;
    fn poll(fds: *mut PollFd, count: u64, timeout_ms: i32) -> i32;
    fn waitpid(pid: i32, status: *mut i32, options: i32) -> i32;
    fn kill(pid: i32, signal: i32) -> i32;
    fn _exit(code: i32) -> !;
}
```

The import contracts are taken as axioms, which is what `axioms = ["spawn"]` in
`BUILD.bazel` records. The binary's verdict is therefore conditional. Everything
above the boundary — the allowlist, the caps, the observation formatting — is
checked with the crate.

This is the smallest foreign surface that a coding agent can have: ten libc
calls in one 251-line module, with no logic that decides whether a command is
allowed.

## 6. Deliberately not ported (with reasons)

| Node subsystem | Status | Reason |
|---|---|---|
| TUI renderer, markdown, vim keys, diff view | Not ported | ~7,800 LOC of presentation; the REPL keeps the commands and the step view |
| Daemon, lease, run-token (`src/serve/`) | Not ported | Needs a long-lived server and HTTP routing; out of scope for a single binary |
| Workers (bubblewrap), sandbox | Not ported | Needs namespace syscalls beyond the documented FFI set |
| MCP client | Not ported | Needs a JSON-RPC subprocess protocol; the transport (spawn) exists |
| Plugins, hooks, skills, goals, learn | Not ported | Each is a subsystem with its own persistence format |
| Browser/computer/voice/vision tools | Not ported | Need a browser driver, a display server, audio, and an image codec |
| HTTPS gateways | Blocked | No TLS in Rattle's library; `http.rt` refuses with a named reason |
| 78 tool names | 9 ported | The rest depend on the subsystems above |

`09-compatibility.md` gives the full matrix.
