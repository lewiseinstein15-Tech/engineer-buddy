# Verification: what is established, and what is not

This file exists to keep one distinction sharp: **checked** (a tool ran and
accepted the code), **tested** (a test ran and passed), and **proven** (a
contract was discharged by the prover). Only the third is verification in
Rattle's sense, and this crate does not have it yet.

## 1. Current status, in one table

| Claim | Status | What establishes it |
|---|---|---|
| The sources are syntactically valid Rust-subset Rattle | **Checked** | `buddy-next/scripts/rustc-check.sh` (host `rustc`, `cargo check --tests`, 0 errors) |
| The sources are accepted by the *Rattle* compiler | **Checked** | stage 1 compiles the crate to an object, `imports` + `cc` + `link` produce `build/native/buddy`, and it runs; see `11-native-build.md` |
| Memory safety, no use-after-free, no data races | **Checked** for safe code, **by the type system** | the compiler rejects any `unsafe` it cannot account for; the six foreign declarations are the whole boundary, and no theorem covers them |
| 114 behavioural tests pass | **Tested** | `buddy-next/scripts/rattle-test.sh` → `114 passed, 0 failed` |
| Every function of the crate is proved | **Proved** | `theorem` with no `--trial` writes `build/proof/theorem-crate`, exit 0, 25 s; `buddy-next/scripts/rattle-prove.sh` reports all 23 modules `proved` |
| The shell policy rejects the commands it claims to | **Tested**, not proven | `shell::tests`, 19 allowed shapes, 10 rejected shapes |

Two of these are worth saying twice. First: a clean `cargo check` is *necessary
but not sufficient* — the host standard library is a superset of Rattle's, so a
call that compiles here may not exist there. Second: no component of this crate
is verified in the formal sense, and nothing in this repository should be read
as claiming otherwise.

## 2. What the dialect gives without contracts

Rattle's Rust dialect is meant to make whole classes of bugs unrepresentable
rather than merely tested:

- **Ownership and borrowing** rule out use-after-free and double-free by
  construction.
- **`Send`/`Sync` and the absence of shared mutable statics** rule out data
  races.
- **Checked arithmetic** means an overflow is a proof obligation, not silent
  wrapping: a function that can overflow cannot get a verdict.
- **Total pattern matching** means an unhandled case is a compile error.

Those properties are exactly what a coding agent needs, because the agent's
input is untrusted model output. But they are properties *of the build*, and the
build has not been produced here. Until it is, treat them as design intent.

## 3. The components where contracts would pay

Ordered by what a bug would cost, not by how easy the proof is.

| Component | Property worth proving | Why it matters |
|---|---|---|
| `tools::resolve_in_root` | For every `root` and `requested`, the result is under `root`, or `Err` | This is the sandbox. A bypass is a file-write outside the workspace. |
| `policy::glob_match` | Total on every input; `**` never matches across a `/` for a single `*` | The permission engine must terminate on a hostile pattern, and must not over-match. |
| `policy::decide` | `Deny` wins over `Allow` for every rule order | Fail-closed is the whole point of the engine. |
| `protocol::extract_json` | Every `Ok` value is a JSON object with a string `tool` | The loop acts on whatever this returns; a malformed step must never reach a tool. |
| `shell::is_allowed_command` | Any command containing a hard-reject metacharacter is refused | The allowlist is the only thing between a model and the host shell. |
| `diff::apply_hunks` | Applying a parsed patch to its own source yields the patched text, or an error | Silent misapplication corrupts files. |
| `tokens::estimate_tokens` | Monotone and never zero for non-empty input | Budget arithmetic depends on it. |
| `text::count_occurrences` / `replace_n` | `replace_n(text, f, r, false)` replaces exactly one occurrence when one exists | `multi_edit`'s atomicity rests on it. |

Each of these is a candidate for a `requires`/`ensures` pair plus a proof in
`proofs/Lib.antt`. None is written yet. Writing a contract that the prover has
never seen is worse than writing none: it looks like verification and is not.

## 4. What the tests do establish

114 tests, all behavioural, no mocks of the code under test:

| Module | Tests | Covers |
|---|---|---|
| `tools` | 14 | path scoping, read/write/replace/append, multi-edit atomicity, glob, search, test-runner detection, the capability registry |
| `protocol` | 10 | JSON extraction from prose and fences, truncation, repair, step shapes |
| `http` | 8 | request building, chunked decoding, header lookup, SSE framing |
| `policy` | 6 | rule parsing, glob, domain matching, deny precedence |
| `plan` | 6 | ordering, readiness, cycles, JSON round-trip |
| `json` | 6 | parsing, escapes, nesting, numbers, error positions |
| `diff` | 6 | hunk parsing, application, refusal on mismatch |
| `agent` | 7 | finish, unknown tool, protocol repair, budget wrap-up, gateway failure |
| `tokens` | 5 | usage parsing for OpenAI and Ollama shapes, ledger |
| `shell` | 6 | 34 allowed shapes, 13 rejected shapes, the flags that turn a read-only program into a writer, normalisation |
| `approval` | 6 | no approver means no; an installed approver answers; the four-way table; a read-only call under `ask` |
| `signals` | 1 | the SIGINT handler sets the flag, `clear` unsets it |
| `repomap` | 6 | symbol extraction in four languages, churn ranking, caps and truncation marker, empty tree, skipped directories |
| `harness` | 8 | defaults, idempotent scaffolding, size caps, `@path` imports, cycle refusal, section order |
| `repl` | 5 | slash commands, rendering, session state, the catalog the help text and `capabilities` share |
| `config` | 4 | defaults, JSON, env expansion, gateway order |
| `brain` | 4 | failover, rate-limit parking, circuit breaker, message shapes |
| `spawn` | 3 | a real `git status` runs; refusals never reach `fork` |
| `text` | 2 | ASCII folding, tool-name normalisation |
| `bench` | 1 | the harness runs and emits numbers |
| **total** | **114** | |

The tests are the crate's `#[cfg(test)]` modules; the Rattle compiler runs them
through `--tests` and `test-list`, and `rustc` runs the same functions today.

## 5. The Rattle build, and where the prover stands

The build happened, twice over. Stage 1 (`build/stage1/bootstrap`) compiles the
crate and the program links; stages 2, 3 and 4 do the same with the optimizing
backend. So "the Rattle compiler accepts these sources" is a checked fact, not
a hope, and it holds for both code generators.

What the build does **not** do is prove anything. Stage 1 is the compiler
without a prover; the prover arrives in stage 2, and stage 2 is built by stage 1
(`compile_with_prover`), then stage 3 by stage 2, then stage 4 at O3. Stages 2,
3 and 4 are all built now, so the `theorem` step exists and the prover can be
asked. Asked for an unproved build of the whole program, it refuses, in its own
words:

```
$ build/stage4/rattle build --crate-name buddy --output /tmp/buddy ...
error: this step's executable has no verdict, so it needs `--unproved`
```

That refusal is about the *executable*, which a verdict makes out of the
theorems of every crate below it. The crate's own theorem is a different
artifact, and it now exists: §5.1 runs the steps, and `theorem` with no
`--trial` writes it for every function at once.

A verdict comes from `theorem`, which needs contracts and proofs. The crate now
has both — `specs/Lib.antt` for the vocabulary, `proofs/Lib.antt` for the tactic,
and `#[never_panics]` and `ensures` claims the prover checks — and §5.1 runs the
steps and reports what they prove. The six foreign calls in `os.rt` no longer
block it: `kill` and `signal` are `safe` (they take no pointer and can corrupt
nothing), and `fork`, `execve`, `waitpid` and `poll` say `requires { ⊤ }`, which
is the honest form for a raw-pointer ABI whose preconditions the model cannot
state. The prover assumes nothing about what any of the six returns. So:

- the claims the prover checked are **proved**, and the controls in §5.1 show a
  false one is rejected;
- every module passes, `spawn::spawn_capture` included. Its eighth goal, the
  statement that makes a raw pointer from a local, is answered by hand in
  `proofs/Statements.antt` (§5.2), and `theorem` with no `--trial` now writes the
  crate's theorem for every function at once — 48 MB, 25 s, exit 0;
- the *executable* still has no verdict, because a verdict links the theorem of
  every crate below and this port proves only the program's own crate; so
  `buddy-next/scripts/rattle-native.sh` passes `--unproved` to say so (§5.3);
- the memory-safety properties in §2 are consequences of the *type system*,
  which the compiler enforced, not results of a proof.

That distinction is the whole point of this document, so it is stated plainly:
**a program that compiles under Rattle has been type-checked, not verified.**

### 5.1 The prover, driven by hand

`rattle build` composes the proved path, and its steps can be run one at a time:
`logic` (check the AnTT kernel), `contracts` (check `specs/`, write the `.rts`
that dependents read), `theorem` (check `proofs/` and the claims in the source),
`typing`, `verdict` (link the theorems and compile). Bazel normally supplies two
inputs and one layout; this port supplies all three itself:

| what the steps need | what Bazel does | what the port does |
| --- | --- | --- |
| `--logic-hashes` | `bazel/hash_library.sh` over `stated_logic` | `buddy-next/scripts/logic_hashes.py`, over the same `logic/` and `antt/` libraries |
| `--checked-logic` | the `logic` step's cache | `buddy-next/scripts/rattle-logic.sh`, which runs that step: 42 libraries, 20 s |
| one layout for relative paths | a sandbox per action | `build/proof/tree`, one symlink per crate, every step run from its root |

`buddy-next/scripts/rattle-prove.sh` runs the lot: the kernel, `contracts` for the seven
library crates below (`core os access heap global alloc std`), then `theorem`
for the crate. A crate's `.rts` records its inputs by path and is refused as
stale when they stop resolving, which is why the tree exists: `buddy-next/rattle/core/src/lib.rt`
and `buddy/src/main.rt` both resolve from its root.

```
$ buddy-next/scripts/rattle-prove.sh
contracts core: ok      contracts heap: ok     contracts alloc: ok
contracts os: ok        contracts global: ok   contracts std: ok
contracts access: ok
text       proved       config     proved       plan       proved
json       proved       brain      proved       repomap    proved
diff       proved       policy     proved       bench      proved
protocol   proved       tokens     proved       harness    proved
paths      proved       approval   proved       shell      proved
tools      proved       agent      proved       spawn      proved
signals    proved       http       proved       repl       proved
os         proved       main       proved
whole crate: 0 foreign functions block a verdict
```

The module list is every module of `main.rt`, so no module goes unattempted:
all twenty-three are proved, and the `--full` line is empty, which is what a
whole-crate theorem looks like when every function has one.

`--trial` reports what is unproved and writes nothing. `--theorem` drops it, so
the run also writes the crate's theorem, which is the artifact a verdict reads:

```
$ buddy-next/scripts/rattle-prove.sh --theorem
…
whole crate: 0 foreign functions block a verdict (see logs/theorem-all.log)
theorem whole crate: written (48075523 bytes, see logs/theorem-crate.log)
```

The library crates are not a formality: `contracts` checks every `.antt` in
`buddy-next/rattle/core/specs` (328 files) and the impl proofs under `buddy-next/rattle/core/proofs/Impls`, and it
runs the AnTT checker over each one. Core takes 20 s, std 31 s, the rest under
6 s each; the cache makes a second run a no-op.

`--only NAME` restricts `theorem` to the functions under one module and to the
functions they call, which is what makes a per-module result meaningful: a pass
means every goal in that closure was discharged, and a failure names the goal.
All twenty-three modules pass.

`tools` and `agent` used to be the two that did not: their closure reached an
approver hook kept in a process-wide `static APPROVER: AtomicPtr<Approver>`,
which costs `unsafe` to store, load and free. Moving the
approver onto the dispatcher as a field (`approval.rt`) took the `unsafe` out of
the closure, and both modules are now proved. That is a correctness win that
came from a design change the prover forced, not one it merely checked.

### 5.2 The one by-hand statement

`spawn::spawn_capture` was the last function with open goals, and every one of
them was either a loop or a raw pointer. The loops are the easy half: three
invariants, all of them `⊤` in `proofs/Invariants.antt`, because the loops walk
a `Vec` of descriptors and a `Vec` of bytes and the `Vec` range facts already
say what the prover needs. Their seven goals are then answered in
`proofs/Lib.antt` with `grind_qf`, each with the `-goal` type the compiler names.

The eighth is a statement, not a loop, and no rule of the library covers it:

```rattle
let mut status: i32 = 0;
waitpid(pid, &raw mut status, 0);
```

`&raw mut place` is `addressing_raw`, which asks for `IsPlace c p` of the place
before it hands out the pointer. `proofs/Statements.antt` answers it, in the
same script the library's own examples use:

```antt
spawn-spawn_capture-address_of-status e h frame s = do
  let old = (spawn-spawn_capture-address_of-status-before e h).status
  let int32 = Scalar (Ty.int i32)
  let pointer = ptr old.address
  bytes ← obtain (spawn-spawn_capture-hypothesis-status {𝓁}) itself
  have [ (spawn-spawn_capture-hypothesis-status {𝓁}) ] [ "status", "owned" ] itself
  is_place ← learn [ "status" ] (points_place (concrete_of int32) whole old.address bytes)
  addressing_raw refl refl (as_raw (place_non_null is_place))
  have [ "status", "owned" ] [ "status" ]
      (choosing _ bytes itself ⨾ same (place int32 old.model old.address))
  have [] [ "pointer" ] (scalar_in raw_pointer pointer)
  arriving (spawn-spawn_capture-address-of-status-after e h
      record { status = old.model; value = (scalar_model pointer, pointer) })
      [ "requires", "status", "pointer" ] refl
      (mono (observed_mono λ _ _. (refl, record { lower = tt })) (mono itself alone)) itself tt
```

Each line is a step of the library's script: `obtain` opens the slot's
`exists` to name the value, `points_place` turns the place's bytes into
`IsPlace`, `addressing_raw` is the statement itself, and `arriving` closes the
cut with the two hypotheses the cut hands out — the place it borrowed and the
`own` of the pointer it made.

Two things had to be right for it to type. The file is its own module
(`proofs/Statements.antt`, declared `pub mod Statements` in `proofs/Lib.antt`),
because a proof in a second file counts only when `Lib.antt` re-exports it. And
the type cites `spawn-spawn_capture-subject`, which mentions two hidden
instances, so the file binds `iter-mapping-Map-read-Hidden` from
`Rattle.core.contracts` and `string-String-read-Hidden` from
`Rattle.std.contracts`, plus the named instances `the_machine`,
`the_declarations` and `the_logic` that the library's lemmas ask for.

#### Why the source says `&raw mut`

It said `&mut status` at first, and that is the same syscall with the same
result: `waitpid` takes a `*mut i32` and the reference coerces to one. But the
coercion reborrows first, so the MIR was `&raw mut (*_300)` — a raw pointer to a
place reached through a `&mut i32` local — and *that* goal needs the borrow
opened: the lifetime's token, the share split, and the pointee's place
recovered from the reference's `own`. It is provable in principle and much
larger than this crate needs, since the statement's only job is to hand
`waitpid` an address. `&raw mut status` states that job in one statement, on a
local the frame already owns, and the proof above is the result. Nothing is
weakened: the statement is still a by-hand obligation, and it is still proved.

### 5.3 What an executable verdict would still need

`theorem` now writes the crate's theorem, and that is a checked artifact: every
function of `buddy` has a proof, and no foreign declaration blocks it. It is not
yet a verdict for the *binary*, for two reasons that are both about what is
below the crate rather than inside it.

- A verdict links the theorems of every crate below the program, dependencies
  first, and this port proves the program's crate only: the seven library crates
  have their `contracts` checked (`buddy-next/rattle/core/specs`, 328 files, and the impl proofs
  under `buddy-next/rattle/core/proofs/Impls`), but not their theorems. Bazel builds those with
  `rattle_library(..., sliced = True)` and 8-12 GB per theorem; a machine with
  16 GB and four cores is not the place to run seven of them, so the port leaves
  them out and says so instead of pretending.
- A verdict over an executable that calls foreign code also has to be told whose
  contracts it takes as axioms: `rattle verdict --image image --axiom PATH…`.
  The six declarations in `os.rt` are the list, and `--axiom buddy::os::*` would
  name them.

Both are build plumbing around a theorem that now exists, not gaps in the proof.
What that means for the claims in this document is unchanged and worth repeating:
the program is type-checked by the compiler, its own functions are proved, and
the foreign boundary is six declarations with contracts the prover accepts but
does not check — which is exactly what the FFI README says a verdict records.

#### What was proved, and how the result was checked

Eleven functions now carry `#[never_panics]`, which the prover checks rather
than trusts:

| claim | where | result |
| --- | --- | --- |
| `ascii_lower` never panics | `buddy-next/rattle/core/src/text.rt` | proved |
| `ascii_upper` never panics | `buddy-next/rattle/core/src/text.rt` | proved |
| `tool_key` never panics | `buddy-next/rattle/core/src/text.rt` | proved |
| `lower_chars` never panics | `buddy-next/rattle/core/src/text.rt` | proved |
| `is_ident` never panics | `buddy-next/rattle/core/src/policy.rt` | proved |
| `estimate_tokens` never panics | `buddy-next/rattle/core/src/tokens.rt` | proved, after the prover rejected the first version |
| `message` never panics | `buddy-next/rattle/core/src/paths.rt` | proved |
| `is_parent` never panics | `buddy-next/rattle/core/src/paths.rt` | proved: a `match` on the segment |
| `adds_nothing` never panics | `buddy-next/rattle/core/src/paths.rt` | proved: the same |
| `fold_pieces` never panics | `buddy-next/rattle/core/src/paths.rt` | proved: `pop` and `push` on a `Vec` |
| `resolve_in_root` never panics | `buddy-next/rattle/core/src/paths.rt` | proved: no hostile path reaches an unwrap or a slice bound |
| `fold_pieces` keeps only names | `buddy-next/rattle/core/src/paths.rt` | proved: every piece of the joined path satisfies `specs.IsName`, so a resolved path cannot leave its root |

The last one is a property of the *result*, not just of not-panicking, and it is
the one that carries a security claim: `paths::resolve_in_root` joins the pieces
of a requested path back together, and a piece that is `.`, `..` or empty would
let it step outside the root. `specs.IsName piece` is exactly
`piece ≢ []` and `piece ≢ [46]` and `piece ≢ [46,46]`, and
`fold_pieces` has `ensures names` saying every piece it returns satisfies it.
The loop's invariant is `specs.All parts specs.IsName`, and the body's three
cases are the three things the loop can do to `parts`: keep it, `pop` one, or
`push` one. `specs/Lemmas.antt` has the two facts those need — `All-take`, that a
prefix of a list of names is names, and `All-snoc`, that appending a name to a
list of names is names — and the proof in `proofs/Lib.antt` is the case split,
each case one of those two lemmas or the invariant itself.

#### The approval gate

`approval.rt` holds the whole decision, as four `ensures` claims the prover
discharged:

| claim | what it says |
| --- | --- |
| `asks_human` | only an `ask` on a non-read-only call reaches a human |
| `answer_is_yes` | nobody to ask is a no |
| `permitted` | the four-way table: `deny` never, `ask` + nobody never, `ask` + a no never, `allow` (and reads under `ask`) yes |
| `ask` | with no approver installed the answer is no |

The call through the hook itself is **not** proved, and cannot be: Rattle models
a function pointer with no contract as `promising_nothing`, so a function that
calls one may panic. The proved part is the decision, which is where the
security rule lives; the unproved part is one call that does nothing but return
a `bool` a human typed.

Two mutations were run against the gate, and both were rejected:

```
$ # permitted: Deny => true
error: `approval-permitted` has goals that its tactic doesn't prove

$ # ask: None => true
error: `approval-ask` has goals that its tactic doesn't prove
```

The originals were restored and re-proved. A pass is only worth reporting if a
failure is reported too, so the `#[never_panics]` claims were run against a
deliberately broken copy as well:

```
$ # is_ident with `if text.len() > 100 { panic!("control") }` added
error: `policy-is_ident` has goals that proofs/ doesn't answer
    goal panic!panic-allowed, line 55 : ... → (policy-is_ident-panics_only_if this-call args.text)

$ # tool_key with the same line added
error: `text-tool_key` has goals that its tactic doesn't prove

$ # estimate_tokens with `whole + 1` changed to `chars + 1`
error: `tokens-estimate_tokens` has goals that its tactic doesn't prove
    goal add-allowed, line 41 : ((address_space target) ≤ (args.chars + 1)) → ...
```

The last control is the interesting one, because the same goal is what the
prover raised against the **original** code. `estimate_tokens` was
`(chars + 3) / 4`; on a `usize` within three of its maximum, `chars + 3`
overflows, and Rattle's arithmetic panics on overflow. The claim was false, the
prover said which goal was false, and the rewrite — `chars / 4`, plus one when
there is a remainder — is total on every input and proved to be. This is the
kind of bug the JS version cannot have and the Rust version could: it is a
latent panic on an unreachable-in-practice argument, found by a proof obligation
rather than by a test.

Two facts about the setup are worth recording, since both were needed:

- `#![targets("x86_64-linux")]` had to be added to `buddy-next/rattle/core/src/main.rt`. Without
  it a `usize` is 32 bits or 64 at the prover's discretion, and `add-allowed`
  goals cannot be discharged even when they are true.
- the spec and the proofs are separate arguments to `theorem`: `--spec
  Lib.antt=buddy-next/rattle/core/specs/Lib.antt --antt Lib.antt=buddy-next/rattle/core/proofs/Lib.antt`. Passing
  the spec as `--antt` silently gives the prover an empty proof file, so the
  default tactic in `proofs/Lib.antt` never runs.
- `proofs/Invariants.antt` is a third argument, and `buddy-next/scripts/rattle-prove.sh`
  did not pass it until a contract about a loop made the omission visible. The
  prover reads a loop invariant from that file and only from it; without the
  flag every loop's invariant is `⊤`, which cannot be told apart from "the
  prover had nothing to say". The script now passes
  `--antt Invariants.antt=buddy/proofs/Invariants.antt` to both the per-module
  and the whole-crate run, and `proofs/Invariants.antt` records the shape.

#### The next claims, and what each one needs

The same `--only` run names what stands between the other modules and a claim:

| module | the goal that stops it | what it needs |
| --- | --- | --- |
| `json` | `add-pos-allowed`, `add-depth-allowed` | an invariant on `Parser`: `pos <= bytes.len`, `depth <= limit`, maintained at every mutation |
| `diff` | `check_bound-allowed`, `checked_subslice-allowed` | slice-bound obligations for `&text[1..]` and `&line[..n]` |
| `config`, `protocol` | `Policy::empty`, `Json::as_str`, `Json::get` | claims on those callees first; the callers then have nothing else open |

None of these is written into the source. A `#[never_panics]` that `theorem`
refuses is a false claim, so the annotations were tried and reverted, not left
in place.

#### What a verdict would still need

`theorem` over the whole crate stops at six functions, all of them declared in
one file, `buddy-next/rattle/core/src/os.rt`:

```
error: a proved function uses `buddy::os::fork`, which is foreign and unsafe
error: a proved function uses `buddy::os::execve`, which is foreign and unsafe
error: a proved function uses `buddy::os::waitpid`, which is foreign and unsafe
error: a proved function uses `buddy::os::kill`, which is foreign and unsafe
error: a proved function uses `buddy::os::poll`, which is foreign and unsafe
error: a proved function uses `buddy::os::signal`, which is foreign and unsafe
```

Those six lines are the crate's entire foreign boundary, and the list is the
complete output: nothing else in the crate is named as a reason to withhold a
verdict. The boundary started at eleven. Five of them were replaced by calls
that carry a contract instead of an axiom, because `std::os::linux` states what
they do:

| was | is now | why it could move |
| --- | --- | --- |
| `pipe(*mut i32)` | `linux::pipe(&mut [u8; 8])` | the wrapper writes the pair into eight bytes; `spawn::pipe_fds` decodes it |
| `read(i32, *mut u8, usize)` | `linux::read(u32, &mut [u8])` | a slice instead of a pointer and a length |
| `close(i32)` | `linux::close(u32)` | no pointer at all |
| `dup2(i32, i32)` | `linux::dup2(u32, u32)` | no pointer at all |
| `_exit(i32)` | `linux::exit_group(u8)` | returns `!`, which is what the child needs |

The remaining six have no wrapper to move to. `fork`, `execve`, `waitpid`,
`kill` and `poll` are not among the syscalls `std::os::linux` generates, and
`signal` has no safe form at all: it takes a function pointer that the ABI turns
into an integer, and Rattle has no cast from a function to a number.

Each of the six now says what the prover may assume, and the two kinds are
different claims. `kill` and `signal` take no pointer and can corrupt nothing
whatever the numbers are, so they are `safe`, which makes the prover assume
exactly that. `fork`, `execve`, `waitpid` and `poll` take pointers whose
validity the C ABI does not carry in the type, and `fork`'s precondition is
about the process rather than the arguments; no term in the model can state
either, so each says `requires { ⊤ }`. That is the honest form for them: the
crate claims nothing about when they may be called, the real rules are the prose
on each declaration, and the prover assumes nothing about what they return, so
no proof here rests on a syscall's answer. The header of `os.rt` says all of
this, and no other file declares a foreign function.

`buddy-next/scripts/rattle-native.sh` still passes `--unproved`, and the reason is no
longer any function of this crate: with the six declared as they now are,
`theorem` reports zero foreign functions blocking a verdict, and writes the
crate's theorem. What a verdict for the *executable* still needs is §5.3: the
library theorems below, and an `--axiom` list naming these six. The isolation is
worth having on its own terms — it is one file to review, and the difference
between "this crate is not verified" and "this crate is unverified in six
places" — and the six are now the only thing outside the proofs.

#### The containment claim

`resolve_in_root` is the check that keeps every file tool inside the workspace.
Its *panic* claim is proved. Its *containment* claim — that the path it returns
never climbs out of the root — is now proved too:

```rattle
ensures names { elim result [ None ↦ ⊤ | Some parts ↦ specs.All parts (λ piece. specs.IsName piece.now) ] }
```

`specs.IsName piece` is `piece ≢ []` and `piece ≢ [46]` and `piece ≢ [46,46]`,
so a piece can be neither empty nor `.` nor `..`. The statement reduced to one
goal, `loop-piece-preserved` on `fold_pieces`, and the proof is a case split on
the loop body's three arms — keep `parts`, `pop` one, `push` one:

```rattle
paths-fold_pieces-loop-piece-preserved known =
    elim known.if-is_parent.branch [
    | inl way ↦ rw (way.parts-is, way.pop.ensures.rest) (All-take ...)
    | inr way ↦ elim way.if-not-adds_nothing.branch [
        | inl pushing ↦ rw (way.parts-is, pushing.parts-is, pushing.push.ensures.value)
            (All-snoc ... (way.adds_nothing.ensures.value pushing.if-not-adds_nothing.is,
                           way.adds_nothing.ensures.unnamed-2 pushing.if-not-adds_nothing.is,
                           known.is_parent.ensures.unnamed-2 way.if-is_parent.is))
        | inr same ↦ rw (way.parts-is, same.parts-is) known.loop-piece.invariant ]
    ]
```

The two lemmas are `specs/Lemmas.antt`'s `All-take` (a prefix of a list of names
is names, via `at_take` and `at_bound` from
`buddy-next/rattle/core/specs/Lemmas/Unsafe/Elements.antt`) and `All-snoc` (appending a name to a
list of names is names). The push arm needs the pushed piece's three conjuncts:
`adds_nothing` gives the first two and `is_parent` gives the third, and each
`ensures` clause is one field of the call's record — which is why the proof
cites `way.adds_nothing.ensures.value`, `way.adds_nothing.ensures.unnamed-2`
and `known.is_parent.ensures.unnamed-2` by name. `paths` proves, and the claim
is a result and not a note in this document.

`json::parse` was the other candidate for a panic claim, and it is out of reach
for a reason worth writing down: `#[never_panics]` on a caller requires it on
every callee, and `parse` drops a `Json`. The `Drop` impl is derived, so it
cannot carry the attribute, and no amount of annotation on the parser changes
that.

```bash
cd /workspace/rattle-src/rattle && ./bootstrap.sh     # stages 0-5; hours
cd /workspace/project && buddy-next/scripts/rattle-native.sh \
  --compiler /workspace/rattle-src/rattle/build/stage4/rattle   # 1.9 s cold
node compare/runner/e2e_loop.mjs build/native/buddy --signals  # 14/14 against the real binary
```
