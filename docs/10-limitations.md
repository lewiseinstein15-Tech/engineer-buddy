# Known limitations and remaining work

This is the honest list. Nothing here is softened.

## 1. What the Rattle compiler now builds, and what it does not

**The crate compiles and links natively.** `build/native/buddy` is 831 kB,
produced by the Rattle stage-1 bootstrap compiler with no `rustc` in the loop,
and it runs: `--version`, `--help`, `tools`, `doctor`, `policy`, `bench`,
`-p "<task>"`, and the e2e and CLI-surface suites pass against it (see
`07-testing.md`). Getting there needed one source change, recorded in
`11-native-build.md` §3.2: Rattle has no function-to-integer cast, so the
approver hook and the SIGINT handler hold a boxed function pointer instead of a
`usize`.

What remains true and must not be blurred:

- **The compiler is stage 1, whose backend is the baseline generator.** It is
  correct and unoptimized. Every runtime number for the native column is a
  baseline-generator number, and `08-benchmarks.md` says so at the table.
  Stage 2 and up (optimizing backend, prover) are building; §5 of
  `06-verification.md` records where.
- **No theorem has been checked by the Rattle prover.** The prover exists from
  stage 2 on, but this crate has no verdict: the compiler refuses a proved
  build of it, because `os.rt` is foreign.
  The contracts in `buddy-next/rattle/core/src` are written and unchecked; `12-rattle-
  compatibility.md` lists them.
- **The crate's own `#[test]` functions have not run under Rattle's harness.**
  The bootstrap compiler has no test runner (no `test-list` step, no `build`
  step), so the 114 tests run under the host-rustc mirror. They are a real
  check of the code and of the Rattle-flavoured source, but not of Rattle's
  runtime.
- **The native column of the benchmark is the baseline generator.** It is 4x to
  14x slower than Node on pure computation and 5x to 23x slower than
  `rustc -O` on the same sources. That is a statement about stage 1, and
  nothing here tests an optimizing Rattle backend, because none was built.

## 2. TLS

Every default gateway in the original is HTTPS. Rattle's library has no TLS and
no crypto, so `http.rt` refuses `https://` with a message that names the missing
layer. This blocks the default keyless gateways (`kilo`, `llm7`,
`pollinations`) unless a proxy terminates TLS in front of them.

`05-dependencies.md` §4 lists the three ways out. None is implemented.

## 2a. What the prover still cannot reach

Three things, stated separately because they are different kinds of gap.

1. **The six foreign functions' preconditions.** `fork`, `execve`, `waitpid`,
   `kill`, `poll` and `signal` in `os.rt` have no wrapper in `std::os::linux`,
   so they are `unsafe extern "C"`. They no longer withhold the verdict:
   `kill` and `signal` are `safe` (no pointer, nothing to corrupt at any
   arguments), and the other four say `requires { ⊤ }`, which is what a raw
   pointer ABI allows the model to say. What is *not* established is their real
   precondition — `fork`'s "single-threaded, and the child must not allocate" is
   about the process, not the arguments, and no term states it. The rule is
   prose in `os.rt` and the structure of `spawn`, and the proof assumes nothing
   about what any of the six returns. Shrinking this means moving the pointer
   obligations into the signatures as `std` does (`&mut i32` for `status`,
   `&mut [PollFd]` for `poll`, a `CStr` for `execve`'s path), which is a change
   to `spawn.rt` and `signals.rt` and is listed in §6.
2. **A call through a function pointer.** Rattle models a `fn` pointer with no
   contract as `promising_nothing`, so calling one may panic. That is why
   `approval::ask` states only the no-approver case, and why `#[never_panics]`
   is not claimed on it or on the dispatcher that calls it. The *decision* the
   gate makes is proved; the *call* to a human is not, and cannot be without a
   contract language for hooks that the compiler does not have.
3. ~~**`spawn::spawn_capture`'s eight goals.**~~ — **closed.** All eight are
   answered, so all twenty-three modules and the whole-crate theorem pass. What
   it took is worth recording, because it is the shape any future by-hand
   statement will have.

   *The seven loop goals.* `proofs/Invariants.antt` gives all three loops
   `λ _. ⊤`, which is all they need, and each goal then follows from the
   `-goal` type the compiler names:

   ```antt
   from Rattle.buddy.crate.needs use spawn-spawn_capture-loop-open_fds-init-goal, ...
   pub spawn-spawn_capture-loop-open_fds-init {𝓁} : spawn-spawn_capture-loop-open_fds-init-goal {𝓁}
   spawn-spawn_capture-loop-open_fds-init known = grind_qf
   ```

   The import has to stand at the top of the file, above every declaration, so
   it joins the `Rattle.buddy.crate.needs` line already there rather than sitting
   beside the definitions it serves. With that, the seven pass, and so does
   `spawn-spawn_capture-address_of-status-requires`, whose statement
   `Invariants.antt` gives `requires = λ _. ⊤`.

   *The eighth is a statement proof.* `waitpid(pid, &raw mut status, 0)` turns a
   local into a raw pointer, which no rule covers, so the compiler asks for the
   statement's own proof. `proofs/Statements.antt` is that proof, and the recipe
   has five parts:

   - the file is its own module, so `proofs/Lib.antt` declares `pub mod
     Statements` and re-exports the proof with `pub from
     Rattle.buddy.crate.proofs.Statements use …` — a proof in a second file
     counts only when `Lib.antt` exports it;
   - the type cites `spawn-spawn_capture-subject`, which mentions two hidden
     instances, so the file binds `iter-mapping-Map-read-Hidden` (from
     `Rattle.core.contracts`) and `string-String-read-Hidden` (from
     `Rattle.std.contracts`);
   - the library's lemmas want instances by name, so the file imports
     `the_machine`, `the_declarations`, `the_lifetimes` and `the_notes` from
     `RattleOwnership.Setting` and `the_logic` from `RattleSpecs.Contract`;
   - a hypothesis name is a definition in `needs`, not a string literal, and it
     takes the module's level: `obtain (spawn-spawn_capture-hypothesis-status
     {𝓁}) itself`, in parentheses, because a level argument must follow the name
     it instantiates;
   - the body is the library's own script for `&raw mut`: `obtain` names the
     slot's value, `points_place` makes `IsPlace` from it, `addressing_raw` is
     the statement, `scalar_in` states the new pointer's `own`, and `arriving`
     closes the cut. §5.2 of `06-verification.md` has the script in full.

   *The source says `&raw mut status`.* It said `&mut status`, and that is the
   same syscall, but the coercion reborrows into a temporary, so the MIR was
   `&raw mut (*_300)` — a raw pointer to a place reached through a `&mut i32`
   local. That goal needs the borrow opened (the lifetime's token, the share
   split, the pointee's place recovered from the reference's `own`): provable,
   and far more than a statement whose only job is to hand `waitpid` an address
   should cost. `&raw mut` states the job in one statement on a local the frame
   owns. The statement is still a by-hand obligation, and it is still proved.

## 3. Tool coverage

14 of ~78 declared tool names are ported: the core set the original lists in
`CORE_TOOLS` (`fs_read`, `fs_write`, `fs_edit`, `fs_replace`, `fs_append`,
`fs_list`, `fs_search`, `glob`, `bash`, `test`, `todo`, `say`) plus
`multi_edit` and `skill`. The remaining 64 need
subsystems that are not ported: LSP (JSON-RPC over stdio), MCP (JSON-RPC over
stdio/HTTP), a job table for background shells, a browser driver, a display
server, an image codec, an audio decoder, a database driver, container runtimes,
and 30 external toolchain binaries.

`09-compatibility.md` §5 lists each one and what it needs.

## 4. Missing behaviours inside ported areas

These are inside modules that exist, and are the first things to fix:

1. **Cancellation — ported.** `signals.rt` installs a SIGINT handler that sets
   an `AtomicBool`; the loop checks it at each step boundary and stops with
   `cancelled: interrupted by SIGINT at a step boundary`. Tested by
   `compare/runner/e2e_loop.mjs --signals`. Two caveats: the interrupt lands *after* the
   in-flight model call returns (the HTTP read is not interruptible), and the
   signal handler is an FFI import like `spawn`, so it is outside the proofs.
2. **`ask` — ported, both ways.** A headless run treats `ask` as `deny` and says
   so, which matches the original's unattended default. The REPL installs an
   approver (`approval.rt` + `repl::prompt_approver`) and prompts `[y/N]`,
   defaulting to no on Enter or EOF. As in the original, only risky tools are
   gated — reads and plan calls never prompt.
3. **Tool menu compaction.** The original compacts non-core tools to one
   sentence when the menu exceeds a budget. The port always prints the full
   menu; with 13 tools that is fine, with 78 it would not be.
4. **Streaming.** `sse_data_events` parses an SSE body but nothing streams it
   into the loop, so `duckai` (whose reply is SSE-only) is not wired.
5. **Session persistence.** Nothing is written to disk. `/clear` clears memory
   only. `-c`, `-r`, `--replay` have no store to read.
6. **`#note` — ported.** Notes append to `.buddy/harness/MEMORY.md` and ride into
   later sessions through `assemble`; `/memory` prints the file. The original's
   `/memory` also lists the `@path` import lines it found; the port's does not.
7. **Approval diff preview.** The prompt shows the call's arguments (truncated
   to 400 characters), not a rendered diff. The original shows the diff for
   `fs_edit`/`fs_replace`; `diff.rt` has the machinery, the prompt does not use
   it yet. There is also no "always" answer: every risky call asks again.

## 4a. What was added after the first report

The harness (`.buddy/harness/` defaults, caps, `@path` imports, skill catalog),
the `skill` tool, the `init` subcommand and the repo map are now ported; the
first two were absent when `09-compatibility.md` was first written. The repo map
differs from the original in one place only: symbols inside a file keep
declaration order instead of being sorted by reference count, because the
reference pass reads every file twice and buys a hint, not a truth.

## 5. Deliberate differences

- **`buddy.config.json` instead of `.buddy/settings.json`.** One file, JSON,
  loaded from the working directory (or `BUDDY_CONFIG`). The original merges a
  user file and a project file; the port reads one.
- **Env overrides instead of flags.** `BUDDY_MODEL` and `BUDDY_MAX_STEPS` stand
  in for `--max-turns` and a model flag.
- **`spawn` is unproved.** This is a design choice, not an oversight: it is the
  one module where a libc import is unavoidable, and the crate is arranged so it
  contains no policy.

## 6. Remaining work, in order

1. ~~Let the bootstrap finish and fix the compile errors~~ — done: stage 1
   compiles the crate, two function-pointer casts were the only errors.
2. ~~Build stage 2 and 3 and recompile the crate~~ — done: stages 2, 3 and 4
   are built, the native column is an optimizing build, and stages 2–4 emit
   byte-identical code for this crate. What is left is running the crate's
   tests under Rattle's own harness (`test-list` + a driver)~~ — done:
   `buddy-next/scripts/rattle-test.sh` runs all 114 as Rattle's own machine code, one
   process per test, and they pass. The `rustc` mirror agrees where `cargo` is
   available.
3. ~~Write contracts and proofs so the crate can have a verdict~~ — done for the
   crate: all twenty-three modules prove and `theorem` writes the whole-crate
   theorem (48 MB, 25 s). What is left is the *executable's* verdict, which is
   build plumbing rather than proof: the seven library theorems below the crate,
   and an `--axiom` list for the six foreign declarations
   (`06-verification.md` §5.3). Second, move the pointer obligations of the four
   `requires { ⊤ }` calls into their signatures.
4. Add the functional contracts in `03-design.md` §4 one at a time, with their
   proofs, starting with `tools::resolve_in_root` and `policy::decide`.
5. Add TLS through FFI (or ship the proxy recipe) so the default gateways work.
6. Add cancellation, then session persistence, then subagents (the sync
   primitives for them already exist in `std`).
7. Port the remaining tool families in the order the compatibility table
   suggests: git read/write, http/web, then LSP, then MCP.

## 7. What is genuinely better, and what is not

Better, on the evidence available:

- **The safety-critical core is small and pure.** Path scoping, the deny-first
  policy, the JSON/protocol reader, the diff applier and the plan orderer are
  each a few hundred lines with no I/O, which is what makes a proof tractable.
- **One foreign surface.** Ten libc calls in one module, versus a Node runtime
  whose socket, process and filesystem behaviour is entirely outside the
  program's own types.
- **The shell policy is a function, not a prompt.** `is_allowed_command` is
  testable and, once contracts are added, provable.

Not better, on the evidence available:

- **Coverage.** 13 tools and one alias against ~78; 11 slash commands plus
  `!cmd` and `#note` against 38.
- **Reach.** No TLS means the default gateways do not work.
- **Maturity.** The original has 1,659 tests behind it. The port has 114, run
  under the host compiler only, plus the two cross-implementation suites.
- **Speed, with one caveat that used to be fatal.** Built by stage 2 or later,
  the native binary is 2–5x faster than Node on the parsing and policy paths
  and within 1.1–1.45x of `rustc -O`, and starts in 0.86 ms instead of 155 ms
  at 2.2 MB instead of 76 MB. Built by stage 1 it is 4–14x *slower* than Node
  on those paths, because stage 1 emits baseline code. The caveat is which
  compiler, and a user following `docs/11-native-build.md` gets the good one.
  See `08-benchmarks.md`.
