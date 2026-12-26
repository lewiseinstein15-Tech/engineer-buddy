# The Rattle test harness, vendored

These three files are the Rattle toolchain's own test harness, copied
unmodified from `rattle/bazel/harness/` and `rattle/bazel/run_tests.sh` of
`github.com/anthropics/rattle` (Apache-2.0, headers retained). They are here so
that the suite can be reproduced without checking out the compiler's Bazel
tree; `buddy-next/scripts/rattle-test.sh` builds against them.

| file | what it does |
|---|---|
| `plain.rt` | the harness program: `with_tests!(run_requested)` expands to a call of each of the crate's `#[test]` functions |
| `protocol.rt` | the agreement with `run_tests.sh`: `argv[1]` is a test id in hex; exit 50 is pass, 51 a returned error, 52 no such test |
| `run_tests.sh` | runs each test in a process of its own, so a panic in one cannot pass or fail another |

The contract they implement is the compiler's, not this repository's: a test
gets its own process, a panic is a signal (SIGILL, 132) rather than a return
value, and a test that exits early does not pass. Keeping the driver unchanged
means a passing suite here means what it means for the compiler's own crates.

The one thing that is *not* copied is the `io` harness (`with_io.rt`), which
exists for tests carrying `io` clauses. Buddy's tests have none: they are pure
functions over strings, paths and files, and the file ones go through the
crate's own `spawn`/`std::fs` bindings rather than an `io` clause. If a test
with an `io` clause is added, the suite has to grow that harness too.
