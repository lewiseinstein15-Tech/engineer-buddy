#!/usr/bin/env bash
# rattle-logic.sh — check the AnTT logic without Bazel.
#
# The proving steps (`contracts`, `theorem`, `typing`, `verdict`) need two things
# that Bazel normally makes: a `--logic-hashes` file, which declares each AnTT
# library and hashes its files, and a `--checked-logic` folder, which is AnTT's
# cache after checking them. `buddy-next/scripts/logic_hashes.py` writes the first from
# `bazel/BUILD.bazel`; this script runs the compiler's own `logic` step to make
# the second.
#
#   buddy-next/scripts/rattle-logic.sh                  build/logic/{logic.hashes,checked}
#   buddy-next/scripts/rattle-logic.sh --target logic   a crate's logic, not a program's
#   buddy-next/scripts/rattle-logic.sh --force          check again instead of reusing
#   buddy-next/scripts/rattle-logic.sh --args           print the --logic words and stop
#
# The `logic` step is where the kernel is checked: 42 libraries, about 19 s on
# 4 threads. It writes a cache, so a second crate's proofs reuse it.
#
# Environment: RATTLE_SRC, RATTLE_BIN.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
RATTLE_SRC="${RATTLE_SRC:-/workspace/rattle-src}"
OUT="$ROOT/build/logic"
target=linux_logic
force=0
args_only=0
R="${RATTLE_BIN:-}"

while [ $# -gt 0 ]; do
  case "$1" in
    --target) shift; target="$1" ;;
    --force) force=1 ;;
    --args) args_only=1 ;;
    --compiler) shift; R="$1" ;;
    --out) shift; OUT="$1" ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

if [ -z "$R" ]; then
  for stage in stage4 stage3 stage2; do
    if [ -x "$RATTLE_SRC/rattle/build/$stage/rattle" ]; then
      R="$RATTLE_SRC/rattle/build/$stage/rattle"
      break
    fi
  done
fi
[ -x "$R" ] || { echo "no stage-2+ Rattle compiler found; the prover needs one (docs/11-native-build.md)" >&2; exit 2; }

if [ "$args_only" = 1 ]; then
  python3 "$ROOT/buddy-next/scripts/logic_hashes.py" --rattle-src "$RATTLE_SRC" --target "$target" --args
  exit 0
fi

mkdir -p "$OUT"
if [ "$force" = 0 ] && [ -f "$OUT/logic.hashes" ] && [ -d "$OUT/checked" ] && [ -n "$(ls -A "$OUT/checked" 2>/dev/null)" ]; then
  echo "reusing $OUT/logic.hashes and $OUT/checked"
  exit 0
fi

python3 "$ROOT/buddy-next/scripts/logic_hashes.py" --rattle-src "$RATTLE_SRC" --target "$target" --out "$OUT/logic.hashes"
rm -rf "$OUT/checked"
echo "checking the logic (this is the kernel: 42 libraries)"
"$R" logic --crate-name buddy_logic \
  --logic-hashes "$OUT/logic.hashes" \
  $(python3 "$ROOT/buddy-next/scripts/logic_hashes.py" --rattle-src "$RATTLE_SRC" --target "$target" --args) \
  --threads "${JOBS:-4}" --output "$OUT/checked"
echo "wrote $OUT/checked: $(find "$OUT/checked" -name '*.oantt' | wc -l) cache entries"
