#!/usr/bin/env bash
# net-test.sh — build buddy-net and run its loopback TLS tests.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
if [ -f "$HOME/.cargo/env" ]; then source "$HOME/.cargo/env"; fi
BIN="${BUDDY_NET_BIN:-$ROOT/buddy-next/rust/buddy-net/target/release/buddy-net}"
( cd "$ROOT/buddy-next/rust/buddy-net" && cargo test --release --locked && cargo build --release --locked )
exec python3 "$ROOT/compare/tests/net_e2e.py" "$BIN"
