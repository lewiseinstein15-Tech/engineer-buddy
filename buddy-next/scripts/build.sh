#!/usr/bin/env bash
# build.sh — build the Rattle implementation of Buddy Code.
#
#   buddy-next/scripts/build.sh        build with Bazel (proved, O3)
#   buddy-next/scripts/build.sh --unproved   build with the compiler directly, no Bazel
#   buddy-next/scripts/build.sh --test       build, then run the crate's #[test] functions
#
# Environment:
#   RATTLE_SRC   checkout of anthropics/rattle   (default /workspace/rattle-src/rattle)
#   OUT          where the binary lands          (default ./build)

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
RATTLE_SRC="${RATTLE_SRC:-/workspace/rattle-src/rattle}"
OUT="${OUT:-$ROOT/build}"
CRATE_DIR="$ROOT/buddy-next/rattle/core"
MODE="bazel"

for arg in "$@"; do
  case "$arg" in
    --unproved) MODE="direct" ;;
    --test) MODE="test" ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done

if [ ! -d "$RATTLE_SRC" ]; then
  echo "Rattle source not found at $RATTLE_SRC" >&2
  echo "clone it with: git clone https://github.com/anthropics/rattle \"$RATTLE_SRC\"" >&2
  exit 1
fi

mkdir -p "$OUT"

bazel_build() {
  command -v bazelisk >/dev/null 2>&1 || {
    echo "bazelisk not found. Install it, or use ./build.sh --unproved." >&2
    exit 1
  }
  # MODULE.bazel points at $RATTLE_SRC; rewrite it if the checkout moved.
  sed -i "s|path = \".*\"|path = \"$RATTLE_SRC\"|" "$CRATE_DIR/MODULE.bazel"
  ( cd "$CRATE_DIR" && bazelisk build -c opt //:buddy )
  cp -f "$CRATE_DIR/bazel-bin/buddy" "$OUT/buddy"
  echo "built $OUT/buddy"
}

direct_build() {
  local compiler="$RATTLE_SRC/bazel-bin/compiler/rattle"
  if [ ! -x "$compiler" ]; then
    echo "compiler not found at $compiler" >&2
    echo "build it once with: (cd \"$RATTLE_SRC\" && bazelisk build -c opt //:rattle)" >&2
    exit 1
  fi
  local libs=(core os access heap global alloc std)
  local args=()
  for lib in "${libs[@]}"; do
    local rti="$RATTLE_SRC/bazel-bin/library/$lib/$lib.rti"
    if [ ! -f "$rti" ]; then
      echo "missing library interface $rti" >&2
      exit 1
    fi
    args+=("$lib=$rti")
  done
  # The crate is unproved here because `spawn` is foreign; the other modules
  # still pass their checks when built with proofs.
  "$compiler" build --unproved --crate-name buddy --output "$OUT/buddy" \
    --library-crates "$(IFS=,; echo "${libs[*]}")" \
    "${args[@]}" "buddy=$CRATE_DIR/src/main.rt,core,std"
  echo "built $OUT/buddy"
}

case "$MODE" in
  bazel) bazel_build ;;
  direct) direct_build ;;
  test)
    bazel_build
    ( cd "$CRATE_DIR" && bazelisk test //:buddy_test --test_output=all )
    ;;
esac
