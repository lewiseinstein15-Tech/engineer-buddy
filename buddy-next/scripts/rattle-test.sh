#!/usr/bin/env bash
# rattle-test.sh — run the crate's #[test] functions under the Rattle compiler.
#
# The compiler compiles the tests into the crate's own object (`--tests` keeps
# them), writes the list of them with its `test-list` step, and the vendored
# harness calls one per process. Nothing here uses rustc, cargo or Bazel: every
# step is a `rattle` subcommand, and a test that passes here ran as Rattle's own
# machine code.
#
#   buddy-next/scripts/rattle-test.sh                     build and run, default compiler
#   buddy-next/scripts/rattle-test.sh --compiler PATH     use a stage-2+ compiler
#   buddy-next/scripts/rattle-test.sh --list              write the test list, run nothing
#   buddy-next/scripts/rattle-test.sh --filter PREFIX     run the tests whose name starts so
#   buddy-next/scripts/rattle-test.sh --json FILE         write machine-readable results
#   buddy-next/scripts/rattle-test.sh --compare-mirror    also list the rustc mirror's tests
#                                              and check the two name sets agree
#
# Requires build/native/libs (the seven library crates); if they are absent this
# runs buddy-next/scripts/rattle-native.sh --libs-only first.
#
# Environment: RATTLE_BIN, RATTLE_SRC.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
RATTLE_SRC="${RATTLE_SRC:-/workspace/rattle-src}"
R="${RATTLE_BIN:-}"
LIB="$RATTLE_SRC/rattle/library"
NATIVE="$ROOT/build/native"
OUT="$ROOT/build/tests"
SRC="$ROOT/buddy-next/rattle/core/src"
HARNESS="$ROOT/compare/tests/rattle-harness"
NAME=buddy
IMAGE="$RATTLE_SRC/rattle/build/cargo/x86_64-unknown-linux-musl/release/image"

list_only=0 filter= json= compare=0 timeout=60
while [ $# -gt 0 ]; do
  case "$1" in
    --compiler) shift; R="$1" ;;
    --list) list_only=1 ;;
    --filter) shift; filter="$1" ;;
    --json) shift; json="$1" ;;
    --compare-mirror) compare=1 ;;
    --timeout) shift; timeout="$1" ;;
    -h|--help) sed -n '2,24p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

# Prefer a compiler that has `bodies`: the same crate builds either way, but
# stage 1's object step is `--baseline` and there is no reason to test that.
if [ -z "$R" ]; then
  for stage in stage4 stage3 stage2 stage1/bootstrap; do
    candidate="$RATTLE_SRC/rattle/build/$stage/rattle"
    [ -x "$candidate" ] || candidate="$RATTLE_SRC/rattle/build/$stage"
    if [ -x "$candidate" ]; then R="$candidate"; break; fi
  done
fi
[ -x "$R" ] || { echo "no Rattle compiler found; see docs/11-native-build.md" >&2; exit 2; }

if "$R" --help 2>&1 | grep -q '^  bodies '; then optimized=1; else optimized=0; fi

if [ ! -f "$NATIVE/libs/std.o" ] || [ ! -f "$NATIVE/std.rti" ]; then
  echo "the library crates are not built; building them first" >&2
  "$ROOT/buddy-next/scripts/rattle-native.sh" --libs-only ${R:+--compiler "$R"}
fi

order=(core os access heap global alloc std)
libs=()
args=()
below_bodies=()
below_objects=()
for c in "${order[@]}"; do
  libs+=("$c")
  args+=(--interface "$NATIVE/$c.rti" --codegen-interface "$NATIVE/$c.rtc")
  below_bodies+=("$NATIVE/libs/$c.bodies")
  below_objects+=("$NATIVE/libs/$c.o")
done
library_crates=$(IFS=,; echo "${libs[*]}")

mkdir -p "$OUT/obj" "$OUT/harness"
echo "compiler: $R"
echo "tests:    $SRC/main.rt"

# The crate, with its tests kept.
echo "interface --tests"
"$R" interface --crate-name "$NAME" --tests --library-crates "$library_crates" \
  "${args[@]}" --output "$OUT/$NAME.rti" "$SRC/main.rt"
echo "codegen-interface --tests"
"$R" codegen-interface --crate-name "$NAME" --tests --library-crates "$library_crates" \
  "${args[@]}" --output "$OUT/$NAME.rtc" "$SRC/main.rt"
if [ "$optimized" = 1 ]; then
  echo "bodies --tests"
  "$R" bodies --crate-name "$NAME" --tests --library-crates "$library_crates" \
    "${args[@]}" --output "$OUT/$NAME.bodies" "$SRC/main.rt"
  echo "object --tests"
  "$R" object --crate-name "$NAME" --tests --library-crates "$library_crates" \
    "${args[@]}" --output "$OUT/obj/$NAME.o" "$OUT/$NAME.bodies" "${below_bodies[@]}"
else
  echo "object --tests --baseline"
  "$R" object --baseline --crate-name "$NAME" --tests --library-crates "$library_crates" \
    "${args[@]}" --output "$OUT/obj/$NAME.o" "$SRC/main.rt" "${below_bodies[@]}"
fi
echo "test-list"
"$R" test-list --crate-name "$NAME" --tests --library-crates "$library_crates" \
  "${args[@]}" --output "$OUT/list" "$SRC/main.rt"

count=$(wc -l < "$OUT/list")
echo "$count tests"
if [ "$list_only" = 1 ]; then
  cat "$OUT/list"
  exit 0
fi

# The harness is an ordinary program that depends on the crate built with
# --tests, so `with_tests!` can expand to its test functions.
cp "$HARNESS/plain.rt" "$HARNESS/protocol.rt" "$OUT/harness/"
echo "harness bodies"
"$R" bodies --crate-name harness --library-crates "$library_crates" "${args[@]}" \
  --interface "$OUT/$NAME.rti" --codegen-interface "$OUT/$NAME.rtc" \
  --output "$OUT/harness/harness.bodies" "$OUT/harness/plain.rt"
echo "harness object"
"$R" object --crate-name harness --library-crates "$library_crates" "${args[@]}" \
  --interface "$OUT/$NAME.rti" --codegen-interface "$OUT/$NAME.rtc" \
  --output "$OUT/harness/harness.o" "$OUT/harness/harness.bodies" \
  "${below_bodies[@]}" "$OUT/$NAME.bodies"
echo "harness imports"
"$R" imports --crate-name harness --output "$OUT/harness/imports.o" \
  "${below_objects[@]}" "$OUT/obj/$NAME.o" "$OUT/harness/harness.o"
cc -o "$OUT/harness/image" "$OUT/harness/imports.o"
echo "harness link"
"$R" link --unproved --crate-name harness --image "$OUT/harness/image" \
  --output "$OUT/harness/harness" "${below_objects[@]}" "$OUT/obj/$NAME.o" \
  "$OUT/harness/harness.o"

run_list="$OUT/list"
if [ -n "$filter" ]; then
  grep -E "^[0-9a-f]+ ${filter//./\\.}" "$OUT/list" > "$OUT/list.filtered" || true
  if [ ! -s "$OUT/list.filtered" ]; then echo "no test matches $filter" >&2; exit 2; fi
  run_list="$OUT/list.filtered"
fi

echo
set +e
"$HARNESS/run_tests.sh" "$OUT/harness/harness" "$OUT/harness/harness" "$run_list" "$timeout"
status=$?
set -e

# Count from a fresh run's output is not available here, so re-derive from the list.
if [ -n "$json" ]; then
  python3 - "$OUT/list" "$run_list" "$json" "$R" "$count" <<'PY'
import json, subprocess, sys
list_path, run_path, out, compiler, count = sys.argv[1:6]
names = [line.split()[1] for line in open(list_path) if line.strip()]
run = {line.split()[1] for line in open(run_path) if line.strip()}
json.dump({"compiler": compiler, "tests": count, "names": names,
           "selected": sorted(run), "all": len(run) == len(names)},
          open(out, "w"), indent=1)
print("wrote", out)
PY
fi

if [ "$compare" = 1 ]; then
  echo
  echo "comparing the test names with the rustc mirror's"
  MIRROR="${MIRROR:-/tmp/buddy-rustc-check}"
  "$ROOT/buddy-next/scripts/rustc-check.sh" >/dev/null
  ( cd "$MIRROR" && cargo test --offline -- --list 2>/dev/null ) \
    | sed -nE 's/^([a-z_0-9]+::tests::[^:]+): test$/buddy::\1/p' | sort > "$OUT/mirror.names"
  awk '{print $2}' "$OUT/list" | sort > "$OUT/rattle.names"
  echo "rustc mirror: $(wc -l < "$OUT/mirror.names") tests"
  echo "rattle:       $(wc -l < "$OUT/rattle.names") tests"
  if diff -q "$OUT/mirror.names" "$OUT/rattle.names" >/dev/null; then
    echo "the two name sets are identical"
  else
    echo "the name sets differ:"
    diff "$OUT/mirror.names" "$OUT/rattle.names" || true
    status=1
  fi
fi

exit $status
