#!/usr/bin/env bash
# End-to-end: Rattle core -> buddy-net -> local TLS -> JSON reply.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
BUDDY="${1:-$ROOT/build/native/buddy}"
BUDDY_NET="${2:-$ROOT/buddy-next/rust/buddy-net/target/release/buddy-net}"

for path in "$BUDDY" "$BUDDY_NET"; do
    if [[ ! -x "$path" ]]; then
        echo "missing executable: $path" >&2
        exit 2
    fi
done

exec python3 "$ROOT/compare/tests/core_net_e2e.py" "$BUDDY" "$BUDDY_NET"
