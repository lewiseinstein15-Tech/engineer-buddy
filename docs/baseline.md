# Baseline before the two-language restructure

Recorded on the pre-move tree (`main` + the Rattle port), before any file was
moved. Raw logs are in `build/baseline/` (ignored); this page keeps the
numbers.

| Check | Command | Result |
|---|---|---|
| Native build | `buddy-next/scripts/rattle-native.sh --compiler …/stage4/rattle` | built `build/native/buddy`; **unproved executable** |
| Rattle tests | `buddy-next/scripts/rattle-test.sh` | **115 passed, 0 failed** |
| Proofs | `buddy-next/scripts/rattle-prove.sh --full` | **23/23 modules proved**; whole crate 0 foreign functions block a verdict |
| CLI surface | `node compare/runner/cli-surface.mjs $PWD/build/native/buddy` | **16/16** |
| E2E loop | `node compare/runner/e2e_loop.mjs $PWD/build/native/buddy` | **12/12** |
| E2E + signals | `… --signals` | **14/14** |
| JavaScript suite | `npm run test:ci` | **1,878 pass, 0 fail, 11 skipped**, 45 suites, 89.6 s |
| Rust mirror | `buddy-next/scripts/rustc-check.sh --test` | **not run**: `cargo` is not installed |

The executable is unproved because it calls the six foreign functions in
`buddy-next/rattle/core/src/os.rt`; the module theorems are proved. This distinction is kept in
every later report.

Step 3 installed Rust 1.100.1. `buddy-next/scripts/rustc-check.sh --test` now passes
115 tests after the mirror preprocessing (contracts, `#[never_panics]`,
`#[targets]`, `Model` impl, and a `std::os::linux` shim).
