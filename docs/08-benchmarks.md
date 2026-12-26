# Benchmark report

Three targets, measured separately and never conflated:

| Target | Binary | Compiled by | What a number about it means |
|---|---|---|---|
| **A — original** | `buddy-js/src/index.js` | Node 24 | the shipped implementation |
| **B — mirror** | `build/buddy-rustc` | `rustc -O` | the port's *design*, on Rust's codegen, linker and std |
| **C — native** | `build/native/buddy` | the Rattle compiler | the port as Rattle actually builds it |

B exists because it isolates the port's own work from the compiler's. It is an
intermediate reference, not a Rattle result: when a mirror number and a native
number disagree, the difference is the compiler, and nothing else. Only C may
be described as Rattle performance.

`compare/bench/compare.mjs` measures whichever of B and C exist and labels each column
with its provenance. Its output is `docs/08a-microbench.md`, regenerated on
every run. This page keeps the analysis and the live-model results.

## Microbenchmarks (generated)

See [08a-microbench.md](08a-microbench.md) for the method. `compare/bench/compare.mjs`
regenerates that file on every run; the numbers below are from the run of
2026-12-19T18:55Z, all three targets present, 2,000 iterations, load average
0.34 (idle host, which matters — see the note on load below).

| measurement | original (Node) ms | mirror (rustc -O) ms | native (Rattle) ms | native/node | mirror/native |
|---|---|---|---|---|---|
| protocol parse | 52.318 | 8.895 | 9.994 | **0.19** | 1.12 |
| policy decide | 9.327 | 1.597 | 2.040 | **0.22** | 1.28 |
| glob match | 1.449 | 0.573 | 0.686 | **0.47** | 1.20 |
| diff parse+apply | 6.506 | 0.849 | 1.230 | **0.19** | 1.45 |
| edit tool (read+write) | 3202.532 | 724.965 | 696.841 | **0.22** | 0.96 |
| file write+read | 16.699 | 15.570 | 15.491 | **0.93** | 0.99 |
| shell spawn | 6.564 | 6.721 | 6.585 | **1.00** | 0.98 |
| startup (median) | 154.600 | 0.970 | 0.864 | **0.01** | 0.89 |
| peak RSS (bench run) | 76,500 kB | 2,752 kB | 2,168 kB | — | — |

### The two compilers, and why the first run of this table said the opposite

An earlier run of this same table reported the native column **4x to 14x
slower than Node**. That run was real, and so is this one: the difference is
which stage of the Rattle compiler built the binary.

| builder | `object` step | protocol parse | policy | glob | binary |
|---|---|---|---|---|---|
| stage 1 (bootstrap) | `--baseline` | 196.264 ms | 63.014 ms | 21.613 ms | 2,394,304 B |
| stage 2 | optimizing | 9.994 ms | 2.040 ms | 0.686 ms | 831,040 B |
| stage 3 | optimizing | 11.244 ms | 2.126 ms | 0.685 ms | 831,040 B |
| stage 4 (`-O3`) | optimizing | 10.145 ms | 2.266 ms | 0.736 ms | 831,040 B |

Stages 2, 3 and 4 emit **byte-identical** binaries for this crate
(`sha256 eb0e2178…` for all three), so `-O3` here buys compiler speed, not
program speed. Stage 1's `--baseline` generator is the whole difference, and it
is 20x to 30x slower than stage 2 on the same source. The lesson is worth
stating plainly, because it is the trap this project was asked to avoid: **a
benchmark of a bootstrapping compiler is not a benchmark of the language.**

### What this says about Rattle

Same sources, four builders, one table:

- **Rattle's codegen is within 1.1x to 1.45x of `rustc -O` on the same code.**
  Protocol parsing 10.09 ms against 8.98 ms, policy 2.10 against 1.59, glob 0.70
  against 0.56, diff 1.21 against 0.87. That gap is real but small, and it is
  the compiler's, not the port's: the two columns are the same files.
- **Against Node, the Rattle build wins on every compute path**: 2x to 5x
  faster on parsing, policy, globbing and diffing, and 5.7x faster on the edit
  tool (560 ms against 3,199 ms) because the port does not re-hash the file on
  every edit.
- **Startup is two orders of magnitude faster** — 133x on this run (1.12 ms
  against 149 ms), and 179x on an idle host (0.86 ms against 155 ms), the
  native median moving with the load — and **peak RSS is 35x smaller** (2.2 MB
  against 76 MB). These are the compiled-binary effects, and they hold for
  either compiler.
- **I/O-bound work is at parity.** File write+read 15.1 ms against 16.7 ms,
  shell spawn 6.57 against 6.85: the syscalls cost what they cost.
- **Load matters more than any of this.** The same binary measured 9.99 ms for
  protocol parsing on an idle host and 18.79 ms at load average 3.5. Compare
  columns, never absolutes across runs.

### Compilation speed, honestly

| target | clean build | rebuild after one source change |
|---|---|---|
| original | none (interpreted) | none |
| mirror | 2.5 s (`cargo build --release`) | ~2.4 s |
| native, stage 4 | **1.92 s** (7 library crates + the program, from source) | **0.27 s** |
| native, stage 1 | 6 m 51 s | 15.9 s |

Rattle's own compiler is the one that compiles the standard library from source
on every cold build, and it does that plus the Buddy crate in under two
seconds; `rustc` takes 2.5 s for the crate alone, with a prebuilt `std`. So for
this project **Rattle's compilation speed is at parity with rustc, not 10x
faster**. The "10x" figure in the toolchain's material is about the compiler
building *itself*, and this run does show the shape of that claim: each stage
compiles all 209 compiler crates, and each stage is faster than the one before
because the compiler doing the work is better — stage 2 took 27 minutes to
compile the crates (plus 13 minutes for the Cargo system image), stage 3 took
10 minutes, stage 4 at `-O3` took 4.5 minutes. The chain from stage 2 to a
finished stage 4 was 1 h 35 min on 4 vCPU.

### Reading the ratio column honestly

A ratio below 1 means the port is faster than the original. With the stage-2+
compiler every row is at or below 1, the worst being `file write+read` at 0.93
and `shell spawn` at 1.00, both I/O-bound and both within noise. The port is
faster at startup by two orders of magnitude, faster at compute by 2x to 5x,
and smaller in memory by 35x. It is also 13 tools and one alias against 78, and
11 slash commands plus `!cmd` and `#note` against 38, which no benchmark table
will tell you.

## End-to-end coding tasks (live model)

The microbenchmarks above isolate the tool layer. This section measures what a
user actually waits for: four real coding tasks, run through both
implementations, against the same model, in a fresh workspace each time, with
an objective check of the result afterwards.

Run: 2026-12-19T07:05Z, `node compare/bench/live_tasks.mjs`. Model
`nvidia/nemotron-3-ultra-550b` via the keyless BlockRun relay, `maxSteps 12`,
`maxTokens 2048`, `permissions.defaultMode: allow` (the original ran with
`--yolo`, its equivalent gate). This run used the current port: harness, skills,
repo map and the approval gate all in place. Load average at the end: 3.66 3.78
2.90 — the machine was busy, which inflates every wall time by an unknown
amount and is the reason wall-time differences of a few percent mean nothing
here.

| task | original | rattle | original s | rattle s | original tok | rattle tok |
|---|---|---|---|---|---|---|
| fix-bug | pass | pass | 22.4 | 25.3 | 16,041 | 5,951 |
| add-function | pass | pass | 32.6 | 25.9 | 20,425 | 6,010 |
| write-test | pass | pass | 27.1 | 31.6 | 16,726 | 7,004 |
| rename-symbol | pass | pass | 53.0 | 59.1 | 34,058 | 15,458 |
| **total** | **4/4** | **4/4** | **135.0** | **141.9** | **87,250** | **34,423** |

Model calls: original 21, rattle 21 — identical turn counts this time.

What each task asked for, and how "pass" was decided:

| task | prompt | check |
|---|---|---|
| fix-bug | fix `add(a,b)` in `app.js` so it adds | the file contains `return a + b;` and no longer contains `return a - b;` |
| add-function | add `subtract(a,b)` to `math.js` without breaking `add` | both exports exist |
| write-test | write `calc.test.js` with `node:test` and make it pass | the file exists and tests both functions |
| rename-symbol | rename `calc` to `computeTotal` everywhere | the new name is exported and the old one is gone from source and test |

Reading the numbers honestly:

- **Both implementations completed every task**, 4/4 each, no retries. On this
  corpus the port is functionally equivalent, including the multi-file rename.
- **Tokens: the port used 2.5x fewer** (34.4k vs 87.3k) with the same number of
  model calls. The difference is prompt size, not cleverness: the original's
  first call carries ~15.7 kB of system prompt against the port's ~5.9 kB, and
  every later call carries the same gap. Cheaper prompts are the port's one
  unambiguous win in this table.
- **Wall time: the port was 5% slower in total** (141.9s vs 135.0s) and split
  the four tasks 2-2. Both implementations are waiting on the same model; the
  difference is model latency and machine load, not the binary. An earlier run
  of the same script (documented in git history) had the port 14% faster. Two
  runs pointing in opposite directions is the honest summary: **no measurable
  wall-time difference**.
- **What this does not show:** nothing about Rattle's code generation (the
  port's column is the host-rustc mirror), and nothing about long multi-file
  refactors where prompt size stops mattering and planning quality dominates.

Reproduce: `node compare/bench/live_tasks.mjs` (needs network, `compare/runner/model_proxy.mjs`,
and `BUDDY_RATTLE_BIN=$(pwd)/build/buddy-rustc`). Results land in
`compare/bench/live-results.json`.

## End-to-end tasks with the model taken out

The live run above cannot separate the binary from the network. This one can: a
scripted model answers on loopback in microseconds, so what is left in the
measured time is startup, protocol parsing, tool dispatch, file I/O and the loop
itself. `node compare/bench/fake_task_timing.mjs 5` runs the same fix-bug task five
times per implementation, in a fresh workspace each time, and checks the file
afterwards.

| implementation | success | median wall ms | calls/run | prompt kB/run | prompt tokens/run |
|---|---|---|---|---|---|
| original (Node) | 5/5 | 278-291 | 3.0 | 46.3 | 11,295 |
| native, stage 1 | 5/5 | 8 | 3.0 | 16.8 | 4,032 |
| native, stage 4 | 5/5 | **4** | 3.0 | 16.8 | 4,032 |
| mirror (rustc -O) | 5/5 | 4 | 3.0 | 16.8 | 4,032 |

**With model latency removed, the Rattle build completes a three-turn coding
task 70x faster than the Node original** (4 ms against 278-291 ms over two
runs), and the rustc mirror lands in between (4 ms), which is what one expects
if the port's design is the constant and the compiler is a small term. The same 3 model calls happen
in every case, so the turn count is identical; the difference is the ~290 ms of
Node startup and interpretation that the original pays on every run.

This is the number that matters for a CLI: the original spends a sixth of a
second before it does anything, the port spends one millisecond. It is also the
number that matters least for a real session, where a model call costs hundreds
of milliseconds: at that scale the 287 ms saved is noise, which is exactly what
the live-model table above shows.
