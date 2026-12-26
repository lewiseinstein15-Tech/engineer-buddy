#!/usr/bin/env bash
# rattle-native.sh — build the port with the Rattle compiler, no rustc anywhere.
#
# The stage-1 bootstrap compiler has six steps and no `build`, so this script
# runs them by hand in dependency order. The seven library crates become
# interfaces, codegen interfaces and objects once; they are cached under
# build/native/libs/ and reused until you pass --clean.
#
#   buddy-next/scripts/rattle-native.sh              build build/native/buddy
#   buddy-next/scripts/rattle-native.sh --clean      rebuild the libraries too
#   buddy-next/scripts/rattle-native.sh --libs-only  stop after the libraries
#   buddy-next/scripts/rattle-native.sh --compiler P use another compiler, e.g. build/stage4/rattle
#
# The stage-1 bootstrap compiler has no `bodies` step and its `object` requires
# --baseline, so it emits unoptimized code. Stage 2 and up have `bodies`, and
# their `object` optimizes; the script detects which one it has and uses the
# better path. Measured: the same crate is 20-30x slower when stage 1 builds it.
#
# Environment: RATTLE_BIN (the compiler), RATTLE_SRC (its source tree).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
RATTLE_SRC="${RATTLE_SRC:-/workspace/rattle-src}"
R="${RATTLE_BIN:-$RATTLE_SRC/rattle/build/stage1/bootstrap}"
LIB="$RATTLE_SRC/rattle/library"
OUT="$ROOT/build/native"
SRC="$ROOT/buddy-next/rattle/core/src"
NAME=buddy

clean=0 libs_only=0
while [ $# -gt 0 ]; do
  case "$1" in
    --clean) clean=1 ;;
    --libs-only) libs_only=1 ;;
    --compiler) shift; R="$1" ;;
    -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

[ -x "$R" ] || { echo "no Rattle compiler at $R" >&2; echo "see docs/11-native-build.md" >&2; exit 2; }

# Stage 2 and up compile a crate to `bodies` and optimize them in `object`;
# stage 1 has neither and needs --baseline.
if "$R" --help 2>&1 | grep -q '^  bodies '; then
  optimized=1
else
  optimized=0
fi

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

mkdir -p "$OUT/libs" "$OUT/obj"
if [ "$clean" = 1 ]; then rm -rf "$OUT/libs" "$OUT/obj"; mkdir -p "$OUT/libs" "$OUT/obj"; fi

# The library crates, bottom up: interface, codegen interface, object.
for c in "${order[@]}"; do
  args=()
  for d in ${below[$c]}; do args+=(--interface "$OUT/$d.rti" --codegen-interface "$OUT/$d.rtc"); done
  libs="${below[$c]// /,}"; libs="${libs:+$libs,}$c"
  if [ ! -f "$OUT/$c.rti" ]; then
    echo "interface $c"
    "$R" interface --crate-name "$c" --library-crates "$libs" "${args[@]}" \
      --output "$OUT/$c.rti" "$LIB/$c/src/lib.rt"
  fi
  if [ ! -f "$OUT/$c.rtc" ]; then
    echo "codegen-interface $c"
    "$R" codegen-interface --crate-name "$c" --library-crates "$libs" "${args[@]}" \
      --output "$OUT/$c.rtc" "$LIB/$c/src/lib.rt"
  fi
  if [ "$optimized" = 1 ] && [ ! -f "$OUT/libs/$c.bodies" ]; then
    echo "bodies $c"
    "$R" bodies --crate-name "$c" --library-crates "$libs" "${args[@]}" \
      --output "$OUT/libs/$c.bodies" "$LIB/$c/src/lib.rt"
  fi
  if [ ! -f "$OUT/libs/$c.o" ]; then
    echo "object $c"
    if [ "$optimized" = 1 ]; then
      ins=()
      for d in ${below[$c]}; do ins+=("$OUT/libs/$d.bodies"); done
      "$R" object --crate-name "$c" --library-crates "$libs" "${args[@]}" \
        --output "$OUT/libs/$c.o" "$OUT/libs/$c.bodies" "${ins[@]}"
    else
      "$R" object --baseline --crate-name "$c" --library-crates "$libs" "${args[@]}" \
        --output "$OUT/libs/$c.o" "$LIB/$c/src/lib.rt"
    fi
  fi
done
if [ "$libs_only" = 1 ]; then exit 0; fi

# The program.
args=()
for c in "${order[@]}"; do args+=(--interface "$OUT/$c.rti" --codegen-interface "$OUT/$c.rtc"); done
echo "object $NAME"
if [ "$optimized" = 1 ]; then
  "$R" bodies --crate-name "$NAME" --library-crates core,os,access,heap,global,alloc,std \
    "${args[@]}" --output "$OUT/obj/$NAME.bodies" "$SRC/main.rt"
  ins=()
  for c in "${order[@]}"; do ins+=("$OUT/libs/$c.bodies"); done
  "$R" object --crate-name "$NAME" --library-crates core,os,access,heap,global,alloc,std \
    "${args[@]}" --output "$OUT/obj/$NAME.o" "$OUT/obj/$NAME.bodies" "${ins[@]}"
else
  "$R" object --baseline --crate-name "$NAME" --library-crates core,os,access,heap,global,alloc,std \
    "${args[@]}" --output "$OUT/obj/$NAME.o" "$SRC/main.rt"
fi

# The image carries the foreign calls (`spawn.rt`, `signals.rt`), and the link
# takes every object.
objects=()
for c in "${order[@]}"; do objects+=("$OUT/libs/$c.o"); done
objects+=("$OUT/obj/$NAME.o")

echo "imports"
"$R" imports --crate-name "$NAME" --output "$OUT/obj/imports.o" "${objects[@]}"
echo "cc"
cc -o "$OUT/obj/image" "$OUT/obj/imports.o"
echo "link"
"$R" link --unproved --crate-name "$NAME" --image "$OUT/obj/image" \
  --output "$OUT/$NAME" "${objects[@]}"

echo
echo "built $OUT/$NAME"
"$OUT/$NAME" --version
