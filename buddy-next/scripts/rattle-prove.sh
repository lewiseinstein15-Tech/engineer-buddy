#!/usr/bin/env bash
# rattle-prove.sh — run the prover on the crate, without Bazel.
#
# The proved path is six steps, and `rattle build` runs them in order: `logic`
# (check the AnTT kernel), `contracts` (check a crate's `specs/`, write the
# `.rts` its dependents read), `theorem` (check `proofs/` and the `#[never_panics]`
# and `ensures` claims, write the theorem), `typing`, `verdict` (link and
# compile), `object`. This script runs them by hand for one crate and the seven
# library crates below it.
#
#   buddy-next/scripts/rattle-prove.sh                     everything, and a summary
#   buddy-next/scripts/rattle-prove.sh --modules text,json only those modules' theorems
#   buddy-next/scripts/rattle-prove.sh --below             contracts of the libraries only
#   buddy-next/scripts/rattle-prove.sh --full              also try the whole-crate theorem
#   buddy-next/scripts/rattle-prove.sh --theorem           also write it, with no --trial
#   buddy-next/scripts/rattle-prove.sh --clean             drop the caches and start over
#
# Two things have to hold for the steps to run at all, and Bazel normally
# arranges both:
#
#   * the steps share one directory layout, because a `.rts` records its inputs
#     by path and is refused as stale when they no longer resolve. The script
#     builds that layout at build/proof/tree: one symlink per crate, named as
#     the crate is, so `buddy-next/rattle/core/src/lib.rt` and `buddy/src/main.rt` both resolve
#     from the tree's root, and every step runs with the root as its directory.
#   * `--logic-hashes` and `--checked-logic` come from buddy-next/scripts/rattle-logic.sh.
#
# What a pass means: `theorem` returning 0 for `--only NAME` means the prover
# discharged every goal of the functions under that module and of the functions
# they call. It is not a verdict for the binary: the `--full` run proves every
# function of the crate at once, and it is the only line that says whether the
# crate as a whole has a verdict.
#
# Environment: RATTLE_SRC, RATTLE_BIN.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
RATTLE_SRC="${RATTLE_SRC:-/workspace/rattle-src}"
R="${RATTLE_BIN:-$RATTLE_SRC/rattle/build/stage4/rattle}"
OUT="$ROOT/build/proof"
NATIVE="$ROOT/build/native"
LOGIC="$ROOT/build/logic"
THREADS="${THREADS:-4}"
# Every module of main.rt, so the summary leaves no module unattempted.
MODULES="text,json,diff,protocol,config,brain,policy,tokens,paths,approval,tools,agent,\
plan,repomap,bench,harness,shell,spawn,signals,http,repl,os,main"
order=(core os access heap global alloc std)
declare -A below=(
  [core]=""
  [os]="core"
  [access]="core os"
  [heap]="core os access"
  [global]="core"
  [alloc]="core global"
  [std]="core os access heap global alloc"
)
clean=0
do_below=1
do_modules=1
do_full=1
do_theorem=0

while [ $# -gt 0 ]; do
  case "$1" in
    --modules) shift; MODULES="$1"; do_modules=1 ;;
    --below) do_modules=0; do_full=0 ;;
    --no-full) do_full=0 ;;
    --full) do_full=1 ;;
    --theorem) do_theorem=1 ;;
    --clean) clean=1 ;;
    --threads) shift; THREADS="$1" ;;
    --compiler) shift; R="$1" ;;
    --out) shift; OUT="$1" ;;
    -h|--help) sed -n '2,40p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

[ -x "$R" ] || { echo "no compiler at $R (set RATTLE_BIN or --compiler)" >&2; exit 2; }

if [ "$clean" = 1 ]; then rm -rf "$OUT"; fi
mkdir -p "$OUT/libs" "$OUT/logs" "$OUT/tree"

# The shared layout: every crate at its own name under one root.
tree="$OUT/tree"
for c in "${order[@]}"; do
  ln -sfn "$RATTLE_SRC/rattle/library/$c" "$tree/$c"
done
ln -sfn "$ROOT/buddy-next/rattle/core" "$tree/buddy"

# The kernel, then the `--logic` words that name it.
"$ROOT/buddy-next/scripts/rattle-logic.sh" --compiler "$R" --out "$LOGIC" >"$OUT/logs/logic.log" 2>&1 ||
  { echo "the logic step failed; see $OUT/logs/logic.log" >&2; exit 1; }
read -r -a logic_args <<<"$(python3 "$ROOT/buddy-next/scripts/logic_hashes.py" --args)"
[ "${#logic_args[@]}" -gt 0 ] || { echo "logic_hashes.py printed no --logic words" >&2; exit 1; }

# Interfaces and codegen interfaces of the libraries, from a native build. The
# `contracts` step reads the crate below it through these.
for c in "${order[@]}"; do
  [ -f "$NATIVE/$c.rti" ] || { echo "missing $NATIVE/$c.rti; run buddy-next/scripts/rattle-native.sh first" >&2; exit 2; }
done

run_below() {
  local c b libs specargs=() cargs=()
  cd "$tree"
  for c in "${order[@]}"; do
    if [ -f "$OUT/libs/$c.rts" ]; then
      echo "contracts $c: cached"
      continue
    fi
    specargs=()
    while IFS= read -r f; do specargs+=(--antt "${f#$c/specs/}=$f"); done < <(find "$c/specs" -name '*.antt' 2>/dev/null | sort)
    while IFS= read -r f; do specargs+=(--antt "../${f#$c/}=$f"); done < <(find "$c/proofs" -path "$c/proofs/Impls*" -name '*.antt' 2>/dev/null | sort)
    cargs=()
    for b in ${below[$c]}; do
      cargs+=(--interface "$NATIVE/$b.rti" --codegen-interface "$NATIVE/$b.rtc" --contracts "$OUT/libs/$b.rts")
    done
    libs=""
    for b in ${below[$c]}; do libs="$libs$b,"; done
    libs="$libs$c"
    echo "contracts $c: checking"
    if "$R" contracts --crate-name "$c" --library-crates "$libs" \
        --logic-hashes "$LOGIC/logic.hashes" "${logic_args[@]}" \
        --checked-logic "$LOGIC/checked" --threads "$THREADS" \
        "${cargs[@]}" "${specargs[@]}" \
        --output "$OUT/libs/$c.rts" "$c/src/lib.rt" >"$OUT/logs/contracts-$c.log" 2>&1; then
      echo "contracts $c: ok"
    else
      echo "contracts $c: FAILED (see $OUT/logs/contracts-$c.log)" >&2
      return 1
    fi
  done
}

theorem_common() {
  local c b
  for c in "${order[@]}"; do
    theorem_args+=(--interface "$NATIVE/$c.rti" --codegen-interface "$NATIVE/$c.rtc" --contracts "$OUT/libs/$c.rts")
  done
}

theorem_args=()
theorem_common
libs=""
for c in "${order[@]}"; do libs="$libs$c,"; done
libs="${libs%,}"

prove() {
  local module="$1" mode="$2"
  local log="$OUT/logs/theorem-$module.log"
  ( cd "$tree" && "$R" theorem --crate-name buddy --library-crates "$libs" \
      --logic-hashes "$LOGIC/logic.hashes" "${logic_args[@]}" \
      --checked-logic "$LOGIC/checked" --threads "$THREADS" \
      "${theorem_args[@]}" \
      --spec Lib.antt=buddy/specs/Lib.antt --spec Lemmas.antt=buddy/specs/Lemmas.antt \
      --antt Lib.antt=buddy/proofs/Lib.antt \
      --antt Invariants.antt=buddy/proofs/Invariants.antt \
      --antt Statements.antt=buddy/proofs/Statements.antt \
      --only "$module" $mode \
      --output "$OUT/theorem-$module" buddy/src/main.rt ) >"$log" 2>&1
}

printf '%-10s %s\n' "module" "theorem (--trial)" >"$OUT/summary.txt"
if [ "$do_below" = 1 ]; then
  run_below | tee -a "$OUT/summary.txt"
fi

if [ "$do_modules" = 1 ]; then
  IFS=',' read -r -a mods <<<"$MODULES"
  for m in "${mods[@]}"; do
    if prove "$m" "--trial"; then
      printf '%-10s proved\n' "$m" | tee -a "$OUT/summary.txt"
    else
      printf '%-10s UNPROVED\n' "$m" | tee -a "$OUT/summary.txt"
    fi
  done
fi

if [ "$do_full" = 1 ]; then
  ( cd "$tree" && "$R" theorem --crate-name buddy --library-crates "$libs" \
      --logic-hashes "$LOGIC/logic.hashes" "${logic_args[@]}" \
      --checked-logic "$LOGIC/checked" --threads "$THREADS" \
      "${theorem_args[@]}" \
      --spec Lib.antt=buddy/specs/Lib.antt --spec Lemmas.antt=buddy/specs/Lemmas.antt \
      --antt Lib.antt=buddy/proofs/Lib.antt \
      --antt Invariants.antt=buddy/proofs/Invariants.antt \
      --antt Statements.antt=buddy/proofs/Statements.antt \
      --trial --output "$OUT/theorem-all" buddy/src/main.rt ) >"$OUT/logs/theorem-all.log" 2>&1 || true
  foreign=$(grep -c 'is foreign and unsafe' "$OUT/logs/theorem-all.log" || true)
  printf 'whole crate: %s foreign functions block a verdict (see logs/theorem-all.log)\n' \
    "$foreign" | tee -a "$OUT/summary.txt"
fi

# `--trial` reports what is unproved and writes nothing. Without it, `theorem`
# writes the crate's theorem: every function at once, and the artifact a verdict
# would read.
if [ "$do_theorem" = 1 ]; then
  if ( cd "$tree" && "$R" theorem --crate-name buddy --library-crates "$libs" \
      --logic-hashes "$LOGIC/logic.hashes" "${logic_args[@]}" \
      --checked-logic "$LOGIC/checked" --threads "$THREADS" \
      "${theorem_args[@]}" \
      --spec Lib.antt=buddy/specs/Lib.antt --spec Lemmas.antt=buddy/specs/Lemmas.antt \
      --antt Lib.antt=buddy/proofs/Lib.antt \
      --antt Invariants.antt=buddy/proofs/Invariants.antt \
      --antt Statements.antt=buddy/proofs/Statements.antt \
      --output "$OUT/theorem-crate" buddy/src/main.rt ) >"$OUT/logs/theorem-crate.log" 2>&1; then
    printf 'theorem whole crate: written (%s bytes, see logs/theorem-crate.log)\n' \
      "$(wc -c <"$OUT/theorem-crate")" | tee -a "$OUT/summary.txt"
  else
    printf 'theorem whole crate: FAILED (see logs/theorem-crate.log)\n' | tee -a "$OUT/summary.txt"
    exit 1
  fi
fi

echo
cat "$OUT/summary.txt"
