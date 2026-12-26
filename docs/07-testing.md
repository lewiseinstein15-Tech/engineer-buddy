# Test suite

## 1. Where the tests live

Rattle runs `#[test]` functions from the crate itself; there is no separate test
directory and no test framework to install. Each module in `buddy-next/rattle/core/src/` ends
with a `#[cfg(test)] mod tests` block, so a test sits next to the code it
constrains and a change that breaks it fails the same build.

```
buddy-next/rattle/core/src/json.rt     6 tests   scalars, structures, garbage, depth, strings, helpers
buddy-next/rattle/core/src/protocol.rt 10 tests  direct, prose, fences, trailing commas, quotes, braces, errors, truncation, say
buddy-next/rattle/core/src/policy.rt   6 tests   rule parsing, glob, deny-wins, default mode, domains, tool normalisation
buddy-next/rattle/core/src/diff.rt     6 tests   metadata, digest, apply, mismatch, generation, big-input fallback
buddy-next/rattle/core/src/tokens.rt   5 tests   estimate, OpenAI usage, Ollama usage, absent usage, ledger source
buddy-next/rattle/core/src/plan.rt     6 tests   ordering, cycles, unknown deps, duplicates, readiness, JSON round trip
buddy-next/rattle/core/src/config.rt   4 tests   defaults, overrides, malformed file, env expansion
buddy-next/rattle/core/src/http.rt     8 tests   URL, response, garbage, chunked, truncation, SSE, https refusal
buddy-next/rattle/core/src/brain.rt    4 tests   failover, breaker, rate-limit parking, all-failing
buddy-next/rattle/core/src/tools.rt   10 tests   path escapes, write/read, replace-all, multi-edit atomicity,
                                 runner detection, occurrence counting, denial, unknown tool
buddy-next/rattle/core/src/shell.rt    6 tests   allowed shapes, rejects, writer flags, unknown programs, length,
                                 normalisation
buddy-next/rattle/core/src/spawn.rt    3 tests   exit decoding, refusal before the boundary, a vetted command
buddy-next/rattle/core/src/agent.rt    7 tests   finish, say, repair, tool run, per-tool cap, budget wrap-up,
                                 gateway failure
buddy-next/rattle/core/src/repl.rt     4 tests   slash parsing, help, result rendering, missing result
buddy-next/rattle/core/src/text.rt     2 tests   ASCII folding, tool-name normalisation
buddy-next/rattle/core/src/bench.rt    1 test    the benchmark itself runs
                       ────────
                        88 tests
```

The same 88 functions run today under the host Rust compiler, which is how they
are exercised while the Rattle bootstrap is unfinished:

```bash
buddy-next/scripts/rustc-check.sh --test     # 88 passed; 0 failed
```

## 2. Running them

### 2.1 Under the Rattle compiler, with no rustc and no Bazel

```bash
buddy-next/scripts/rattle-test.sh                  # build the tests, run all 114
buddy-next/scripts/rattle-test.sh --compare-mirror # also check the name sets agree
buddy-next/scripts/rattle-test.sh --filter policy  # one module
```

Result, reproducible from a clean checkout with `build/native/libs` present:

```
114 passed, 0 failed
```

The path is the compiler's own, run by hand. `interface`, `codegen-interface`,
`bodies` and `object` all take `--tests`, which keeps the `#[test]` functions in
the crate's object instead of discarding them; `test-list` writes one line per
test, `<id> <name> <expected> [<text>]`, with the id the harness passes back in
`argv[1]`. The harness is `compare/tests/rattle-harness/plain.rt` (vendored from the compiler,
Apache-2.0), whose `with_tests!(run_requested)` builtin expands to a call of each
test, compiled as an ordinary program that depends on the test-bearing crate.
`compare/tests/rattle-harness/run_tests.sh` then runs each test **in a process of its own** and
reads the exit status: 50 passed, 51 returned an error, 52 no such test, 132
panicked (SIGILL), 133 out of room, 124 timeout.

That contract is why a pass here means something: the tests are not merely
compiled, they execute as Rattle's own machine code, one process each, and a
panic cannot be mistaken for a pass.

| measurement | native (Rattle) | rustc mirror |
|---|---|---|
| tests | 114 | 114 |
| names identical | yes (`--compare-mirror`) | — |
| build + run, whole script | **1.04 s** | 2.5 s + 0.04 s |
| run only, one process per test | 0.41 s | — |
| run only, one process, threads | — | 0.04 s |

The last two rows are a methodology difference, not a compiler one: the Rattle
driver forks a process per test (the compiler's rule, so a panic in one cannot
touch another), and cargo runs them all in threads in one process. Per test the
fork costs about 3.8 ms, which is the same order as the test bodies themselves.

### 2.2 What the native run does not cover

- **No `io` clauses.** The compiler has a second harness (`with_io.rt`) for
  tests that declare an `io` clause, because those need the log of system calls
  a proved program keeps. Buddy's tests have none, so the suite builds only the
  plain harness. A test with an `io` clause would need that harness added to
  `compare/tests/rattle-harness/`, and `docs/10-limitations.md` says so.
- **No `ForTests.antt`.** `--tests` reads one when the crate is being *proved*
  (it declares the tests to the logic). This crate is unproved, so the file is
  not consulted and does not exist.
- **No Bazel.** `buddy-next/rattle/core/BUILD.bazel` still declares `rattle_test`, and it would
  run the same tests under Bazel if Bazel were present. It is not present on
  this machine; `buddy-next/scripts/rattle-test.sh` is the reproducible path and the two
  do not disagree about anything except which driver prints the results.

### 2.3 Under the host compiler

```bash
buddy-next/scripts/rattle-test.sh            # 114 passed
```

The mirror exists to isolate the port's design from the compiler: when a test
fails natively but passes here, the difference is the compiler, and when it
fails in both, it is the code. Both suites run against the native Rattle binary
and pass: **16/16** CLI checks and **14/14** loop checks.

## 3. Cross-implementation tests

Two suites compare the port against the original rather than against itself.

**`compare/runner/cli-surface.mjs`** (Node, no model, no network):

```bash
node compare/runner/cli-surface.mjs build/native/buddy  # the Rattle binary
node compare/runner/cli-surface.mjs build/buddy-rustc   # the same sources through rustc
node compare/runner/e2e_loop.mjs build/native/buddy
```

It reads the original's command list from its own `--help`, runs every command
this port claims (`--version`, `--help`, `tools`, `doctor`, `policy`, `bench`),
checks that every name in the original's `CORE_TOOLS` exists in the port's
catalog, and then asks both safety boundaries the same 38 questions — from the
original's `blockedBashReason` and from `buddy policy`. Current result: **16/16
checks pass**, 33/38 verdicts agree, and the port is stricter on the other 5
(`kill`, `pkill`, `bash -c`, `sh -c`, an unknown binary) which is the intended
direction.

**`compare/bench/compare.mjs`** (Node, needs both implementations): the workloads in
`08-benchmarks.md`. Same corpus, same rules, same machine, one table.

**`compare/bench/live_tasks.mjs`** (Node, needs network): four coding tasks run through
both implementations against one live model, each in a fresh workspace, each
checked by an objective assertion on the resulting files. This is the only
suite that exercises the whole loop — model call, protocol parse, tool
dispatch, file write, verification — end to end. Results: `08-benchmarks.md`,
`compare/bench/live-results.json`.

**`compare/runner/e2e_loop.mjs`** (Node, no network): the whole loop on both
implementations against a scripted model — read, edit, finish — plus the same
task with writes not approved, where neither implementation may touch the file.
`--approval` adds three checks on the interactive gate: the REPL prompts before
`fs_edit`, a `y` lets the edit through, and a read never prompts at all.
`--signals` adds two more: the run is interrupted mid-call and must
stop at the next step boundary with a "cancelled" line instead of hanging
(14/14 with the flag). Current result: **12/12 checks pass**; on the first turn the port's prompt is
5,379 bytes against the original's 15,514 for the same task, which is the
context gap in one number.

The live and scripted suites lean on two helpers in `compare/tests/`:

- `fake_model.mjs` — a local model server that answers in both dialects
  (OpenAI chat-completions and Ollama-native) from a policy function, so the
  loop can be driven deterministically with no model and no network. Used for
  protocol work, not for scoring.
- `model_proxy.mjs` — an HTTP→HTTPS bridge. The port has no TLS, so the live
  run puts both implementations behind this proxy: same upstream model, same
  network path, and one place to log prompt tokens, completion tokens and
  latency per call. It is transport only; it rewrites nothing.

## 4. What the tests actually check

The tests are written against behaviour, not implementation:

- **Hostile input.** `json.rt` and `protocol.rt` are fed unterminated strings,
  200-deep nesting, braces inside strings, trailing commas, single quotes, and
  prose with no JSON. Each must produce a typed error, never a panic.
- **Safety ordering.** `policy.rt` asserts that a deny rule beats an allow rule
  and that the default only applies when neither matched.
- **Escape resistance.** `tools.rt` asserts that `../etc/passwd`,
  `src/../../etc/passwd` and `/etc/passwd` are all refused by
  `resolve_in_root`.
- **Termination.** `plan.rt` asserts that a cycle is reported as `Cycle`, not
  looped over; `agent.rt` asserts that the step count never exceeds
  `max_steps + 1`.
- **Honest accounting.** `tokens.rt` asserts that a gateway-reported usage and a
  chars/4 estimate are labelled differently.
- **Refusal before the boundary.** `spawn.rt` asserts that `rm -rf /` is refused
  by the allowlist and never reaches libc.

The tests use real code paths. The only test double is a `Scripted` gateway in
`agent.rt`, which is the seam the router already has (a `Gateway` trait); no
filesystem, policy or protocol call is mocked.

## 5. Equivalence testing against the original

`compare/bench/bench_original.mjs` and `buddy bench` share one corpus of six model
replies and one rule set, so the two implementations can be compared on the same
inputs:

| Corpus entry | What it exercises |
|---|---|
| bare JSON object | the happy path |
| prose + JSON | the balanced scan |
| fenced JSON | fence stripping |
| braces inside a string value | the string-aware scanner |
| trailing comma | the repair pass |
| prose only | the typed failure path |

`compare/runner/cli-surface.mjs` is the functional half: command surface, tool-name
parity with `CORE_TOOLS`, and 38 shell-policy verdicts compared against the
original's own guard. It needs both trees and nothing else — no model, no
network, no toolchain.

The rest of the functional comparison is the checklist in
`09-compatibility.md`, walked by hand against both binaries. That is a weaker
instrument than a test, and it is labelled as one.
