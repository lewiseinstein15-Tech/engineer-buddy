# Build and install

Two things are built: the Rattle toolchain, and the agent on top of it. The
toolchain is the long pole; the agent takes seconds once the toolchain exists.

## 0. What you need

| | |
|---|---|
| OS | Linux x86-64 (the toolchain's image is musl x86-64) |
| Disk | ~12 GB for the toolchain build tree, ~2 GB for the agent |
| Time | the toolchain bootstrap is the slow part: 15 min for stage 0, then 30–120 min for stage 1 on 4 cores |
| Rust | a nightly toolchain, chosen by `antt`'s own `rust-toolchain` file — nothing else needs Rust |
| Network | only while bootstrapping (crates.io for `antt`); the agent itself never calls out except to your model gateway |

Nothing in this repository is installed system-wide. Everything lands under
the checkout you choose.

## 1. The Rattle toolchain

```bash
git clone https://github.com/anthropics/rattle /workspace/rattle-src
cd /workspace/rattle-src/rattle
./bootstrap.sh          # writes build/rattle (stage 5) and the system image
```

`bootstrap.sh` builds six stages:

| Stage | Built by | What it is |
|---|---|---|
| 0 | Cargo | `antt`, the proof checker, as a native binary |
| 1 | stage 0 | a compiler with no prover, deliberately slow |
| 2 | stage 1 | the whole compiler, including the prover |
| 3 | stage 2 | the same, built to develop with |
| 4 | stage 3 | the same at `-O3` |
| 5 | stage 4 | that again; stages 4 and 5 must be byte-identical |

`build/rattle` is stage 5. `build/cargo/x86_64-unknown-linux-musl/release/image`
is the system image the linker needs. If you have a compiler already (a
release tarball, or a previous bootstrap), skip this step:

```bash
./bootstrap.sh build/rattle     # stage 1 only, from an existing compiler
```

## 2. The agent

Two paths, and only the first one works today.

**With the stage-1 bootstrap compiler (works, and is what produced
`build/native/buddy`):**

```bash
buddy-next/scripts/rattle-native.sh              # -> build/native/buddy
buddy-next/scripts/rattle-native.sh --clean      # rebuild the seven library objects too
buddy-next/scripts/rattle-native.sh --libs-only  # stop after the libraries
```

Seven minutes cold, eighteen seconds warm. `11-native-build.md` §3 explains why
the six steps are run by hand: stage 1 has no `build` step.

**With a stage-2 or later compiler, through `build.sh` (not exercised here):**

```bash
./build.sh                      # Bazel: proved, optimised
./build.sh --unproved           # the compiler directly, no proofs
./build.sh --test               # build, then run the crate's #[test] functions
```

That path needs the `build` step and the prover, which stage 1 does not have,
so it could not be exercised. The binary would land at `build/buddy`.
`RATTLE_SRC` points at the toolchain checkout and `OUT` at the output
directory.

The crate's one foreign boundary is `src/os.rt`: `fork`, `execve`, `waitpid`,
`kill`, `poll` and `signal`. Those six have no contracts, so a proved build of
the whole crate is impossible today, which is why `--unproved` exists. The other
syscalls the shell tool needs — `pipe`, `read`, `close`, `dup2`, `exit_group` —
go through `std::os::linux`, which states a contract for each. Everything else in the crate is written to be checkable,
and `docs/06-verification.md` says exactly what is and is not established.

## 3. Run it

```bash
build/native/buddy                 # REPL
build/native/buddy -p "read README.md and summarise it"
build/native/buddy tools           # the tool catalog
build/native/buddy doctor          # probe every configured gateway
build/native/buddy bench 2000      # in-process microbenchmarks, JSON on stdout
```

Configuration is read from `./buddy.config.json`, then `~/.config/buddy/config.json`,
then `$BUDDY_CONFIG`. Environment: `BUDDY_MODEL`, `BUDDY_MAX_STEPS`,
`OLLAMA_HOST`, `OPENAI_API_KEY`, `OPENAI_BASE_URL`.

A minimal config that talks to a local Ollama:

```json
{
  "model": "qwen2.5-coder:7b",
  "gateways": [
    { "name": "ollama", "kind": "ollama", "base_url": "http://127.0.0.1:11434" }
  ]
}
```

## 4. Tests and benchmarks

```bash
./build.sh --test                                  # the crate's tests
node compare/bench/bench_original.mjs 2000                 # the Node implementation
build/buddy bench 2000                             # the Rattle implementation
node compare/bench/compare.mjs                             # both, and the report
```

`compare/bench/compare.mjs` writes `docs/08-benchmarks.md` from measurements it takes
itself; it refuses to invent a number it did not measure.

## 5. Host-Rust type check (development aid)

The dialect is a Rust subset, so the same sources also type-check under `rustc`
with the host standard library. That catches type and borrow errors in seconds
while the Rattle bootstrap is still running. It proves nothing about the Rattle
compiler, and it is not a substitute for `./build.sh`:

```bash
buddy-next/scripts/rustc-check.sh          # cargo check --tests over a mirror of src/
buddy-next/scripts/rustc-check.sh --test   # cargo test, for a fast logic check
```

The mirror strips `#![dialect(Rust)]` and nothing else. Any difference between
what `rustc` accepts and what `rattle` accepts is a real finding about this
crate, which is why the script keeps the diff to zero rather than patching it.
