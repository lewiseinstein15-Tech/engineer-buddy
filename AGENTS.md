# AGENTS.md

Repository memory for Buddy Code. The project has two languages and one
reference implementation.

## Layout

| Path | What it is |
|---|---|
| `buddy-next/rattle/core/src/*.rt` | Rattle agent core: one module per subsystem. |
| `buddy-next/rattle/core/proofs/`, `buddy-next/rattle/core/specs/` | Rattle proofs and specifications. |
| `buddy-next/rattle/core/BUILD.bazel`, `buddy-next/rattle/core/MODULE.bazel` | Optional Bazel build; `buddy-next/scripts/rattle-native.sh` is canonical. |
| `buddy-next/rust/buddy-net/` | Rust `buddy-net` TLS helper; contract and results in `buddy-next/rust/buddy-net/README.md`. |
| `buddy-js/` | JavaScript implementation, tests, assets and scripts. Unchanged. |
| `compare/tests/` | Cross-implementation harness plus `compare/tests/rattle-harness/`. |
| `compare/bench/` | Microbenchmarks and JS-vs-Rattle-vs-net comparison. |
| `buddy-next/scripts/` | Rattle build/test/prove scripts, `buddy-next/scripts/net-test.sh`, `buddy-next/scripts/core-net-test.sh`. |
| `docs/` | Current two-language documents; JS history is in `buddy-js/docs/`. |

## Commands

```bash
buddy-next/scripts/rattle-native.sh --compiler /workspace/rattle-src/rattle/build/stage4/rattle
buddy-next/scripts/rattle-test.sh                 # Rattle #[test] functions
buddy-next/scripts/rattle-prove.sh --full         # contracts + theorem per module + whole crate
node compare/runner/cli-surface.mjs "$PWD/build/native/buddy"
node compare/runner/e2e_loop.mjs "$PWD/build/native/buddy"
node compare/runner/e2e_loop.mjs "$PWD/build/native/buddy" --signals
npm --prefix buddy-js run test:ci      # JavaScript reference suite
buddy-next/scripts/net-test.sh                    # buddy-net build + 21 TLS/stream checks
buddy-next/scripts/core-net-test.sh               # core -> buddy-net -> local TLS end-to-end
cd buddy-next/rust/buddy-net && cargo build --release --locked
```

Rust 1.100.1 is installed. `buddy-next/scripts/rustc-check.sh --test` passes **129**
tests after preprocessing Rattle contracts, `#[never_panics]`, `#[targets]`,
the `Model` impl and the `std::os::linux` shim. The mirror is a type check, not
a proof.

## Status

- The Rattle executable is **unproved** because it calls the six foreign
  declarations in `buddy-next/rattle/core/src/os.rt`. Every Rattle module theorem is **proved**.
- Pre-move baseline: 115 Rattle tests pass; 23/23 module theorems proved;
  CLI 16/16; e2e 12/12 (14/14 with signals); JavaScript 1,878 pass, 0 fail,
  11 skipped. See `docs/baseline.md`.
- Step 4: 122 Rattle tests, 23/23 proofs, 21 buddy-net e2e checks, 6 core ->
  buddy-net -> TLS checks. One real llm7 request returned HTTP 403 (provider
  block page) from an empty directory; no code or secrets were sent.
- Step 5: 129 Rattle tests. A prose final after a successful edit is reasked
  once for a `say` step, never accepted as success; invalid `args` are
  rejected. Raw completions are opt-in with `BUDDY_DEBUG_RAW=1`, written under
  gitignored `.buddy/`. The fake benchmark is complete; the real 10x4 run is
  blocked by provider 429s.
- Pre-step-5: a non-JSON 403 now reports `status 403: response body is not
  JSON`; Kilo succeeded from core (1.35 s) and JavaScript (4.34 s) in an empty
  directory. Core Kilo `baseUrl` must end in `/v1`; the JS gateway appends it.
- No new Rattle axioms. The six `os.rt` declarations are the whole boundary.
- HTTPS gateways in `buddy-next/rattle/core/buddy.config.json` go through buddy-net at
  `net.proxyUrl`; the core sends absolute-form HTTP and never owns TLS. A
  truncated reply is a parse error, and a down buddy-net names the address.
- `buddy-js/` is the behavioural oracle; it is not a runtime dependency of
  the core. JS-only features (sessions, LSP, MCP, background shells, browser,
  containers, database, notebook, vision, voice, git/gh, subagents,
  supervisor, serve/channels, terminal UI, and the 30 toolchain tools) are not
  ported.
- `original/` was deleted after confirming 0 files existed only there. Its 16
  `src` differences were 14 modified files plus `language.js` and
  `linguist-rt.json`; the current `buddy-js/src` is the oracle.

## buddy-net rules

`buddy-next/rust/buddy-net/` owns TLS. It binds loopback only, verifies chain and hostname, allows
only configured gateway hosts and port 443 by default, follows no redirects,
ignores `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`/`NO_PROXY`, and never logs
headers, bodies or tokens. It streams responses so SSE works. `buddy-next/scripts/net-test.sh`
passes 21/21; idle/peak RSS measured at about 3.5/4.7 MiB. No DuckAI adapter.

## Notes

- `stash@{0}` holds the superseded OpenSSL-proxy draft. Keep it until step 4
  passes.
- `build/` is ignored; baseline logs live in `build/baseline/`.
