#!/usr/bin/env bash
# rustc-check.sh — type-check the Rattle sources with the host Rust compiler.
#
# The Rattle dialect is a Rust subset, so `cargo check` over a mirror of src/
# catches type, borrow and name errors in seconds while the Rattle bootstrap is
# still running. It proves nothing about the Rattle compiler: the host standard
# library is a superset, so a clean check here is necessary, never sufficient.
#
#   buddy-next/scripts/rustc-check.sh            cargo check --tests
#   buddy-next/scripts/rustc-check.sh --test     cargo test
#   buddy-next/scripts/rustc-check.sh --release  cargo build --release, copied to build/buddy-rustc
#
# Environment: RUSTUP_TOOLCHAIN (defaults to the toolchain antt pins).

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
MIRROR="${MIRROR:-/tmp/buddy-rustc-check}"
MODE="check"
for arg in "$@"; do
  case "$arg" in
    --test) MODE="test" ;;
    --release) MODE="release" ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done

if [ -z "${RUSTUP_TOOLCHAIN:-}" ]; then
  RATTLE_SRC="${RATTLE_SRC:-/workspace/rattle-src}"
  pinned="$(cat "$RATTLE_SRC/antt/rust-toolchain.toml" 2>/dev/null | sed -En 's/^channel *= *"([^"]+)".*/\1/p' || true)"
  if [ -n "$pinned" ] && [ -d "$HOME/.rustup/toolchains/$pinned-x86_64-unknown-linux-gnu" ]; then
    export RUSTUP_TOOLCHAIN="$pinned-x86_64-unknown-linux-gnu"
  fi
fi

rm -rf "$MIRROR"
mkdir -p "$MIRROR/src"
cat > "$MIRROR/Cargo.toml" <<'EOF'
[package]
name = "buddy-mirror"
version = "0.1.0"
edition = "2024"

[dependencies]
libc = "0.2"

[[bin]]
name = "buddy-mirror"
path = "src/main.rs"
EOF

python3 - "$ROOT" "$MIRROR" <<'PY'
import os, re, sys
here, mirror = sys.argv[1], sys.argv[2]
src = os.path.join(here, 'buddy-next', 'rattle', 'core', 'src')

def strip_model_impls(text):
    marker = "impl Model for"
    while True:
        start = text.find(marker)
        if start < 0:
            return text
        brace = text.find("{", start)
        if brace < 0:
            return text
        depth, index = 0, brace
        while index < len(text):
            if text[index] == "{": depth += 1
            elif text[index] == "}":
                depth -= 1
                if depth == 0:
                    index += 1
                    break
            index += 1
        text = text[:start] + text[index:]

def strip_contracts(text):
    keywords = ("requires", "ensures", "always", "ghost")
    out, i, n = [], 0, len(text)
    while i < n:
        if text.startswith("//", i):
            j = text.find("\n", i)
            j = n if j < 0 else j
            out.append(text[i:j]); i = j; continue
        if text.startswith("/*", i):
            j = text.find("*/", i + 2)
            j = n if j < 0 else j + 2
            out.append(text[i:j]); i = j; continue
        matched = None
        for keyword in keywords:
            if text.startswith(keyword, i):
                before = text[i - 1] if i else " "
                after = text[i + len(keyword)] if i + len(keyword) < n else " "
                if not (before.isalnum() or before == "_") and not (after.isalnum() or after == "_"):
                    matched = keyword; break
        if matched:
            j = i + len(matched)
            while j < n and text[j].isspace(): j += 1
            while j < n and (text[j].isalpha() or text[j] == "_"):
                while j < n and (text[j].isalnum() or text[j] == "_"): j += 1
                while j < n and text[j].isspace(): j += 1
            if j < n and text[j] == "{":
                depth, k = 0, j
                while k < n:
                    if text[k] == "{": depth += 1
                    elif text[k] == "}":
                        depth -= 1
                        if depth == 0:
                            k += 1; break
                    k += 1
                i = k; continue
        out.append(text[i]); i += 1
    return "".join(out)

for name in sorted(os.listdir(src)):
    if not name.endswith('.rt'):
        continue
    text = open(os.path.join(src, name)).read()
    text = text.replace('#![dialect(Rust)]\n', '')
    text = re.sub(r'#!\[targets\([^)]*\)\]\s*', '', text)
    text = re.sub(r'#\[never_panics\]\s*', '', text)
    text = re.sub(r'^use core::marker::Model;\s*$', '', text, flags=re.M)
    text = text.replace('pub safe fn', 'pub fn').replace('safe fn', 'fn')
    text = text.replace('use std::os::linux;', 'use crate::linux_shim as linux;')
    text = strip_model_impls(text)
    text = strip_contracts(text)
    if name == 'main.rt':
        text = 'mod linux_shim;\n' + text
    open(os.path.join(mirror, 'src', name[:-3] + '.rs'), 'w').write(text)

open(os.path.join(mirror, 'src', 'linux_shim.rs'), 'w').write(r"""
pub fn pipe(fds: &mut [u8]) -> i32 {
    let mut pair = [0i32; 2];
    let result = unsafe { libc::pipe(pair.as_mut_ptr()) };
    if result == 0 {
        let bytes = unsafe { std::slice::from_raw_parts(pair.as_ptr() as *const u8, 8) };
        fds[..8].copy_from_slice(bytes);
    }
    result
}

pub fn read(fd: u32, buffer: &mut [u8]) -> isize {
    unsafe { libc::read(fd as i32, buffer.as_mut_ptr() as *mut _, buffer.len()) as isize }
}

pub fn write(fd: u32, buffer: &[u8]) -> isize {
    unsafe { libc::write(fd as i32, buffer.as_ptr() as *const _, buffer.len()) as isize }
}

pub fn close(fd: u32) -> i32 {
    unsafe { libc::close(fd as i32) }
}

pub fn dup2(old: u32, new: u32) -> i32 {
    unsafe { libc::dup2(old as i32, new as i32) }
}

pub fn exit_group(code: i32) -> ! {
    unsafe { libc::_exit(code) }
}
""")
PY

cd "$MIRROR"
case "$MODE" in
  test) cargo test 2>&1 | tail -20 ;;
  release)
    cargo build --release 2>&1 | tail -3
    mkdir -p "$ROOT/build"
    cp "$MIRROR/target/release/buddy-mirror" "$ROOT/build/buddy-rustc"
    echo "wrote $ROOT/build/buddy-rustc"
    ;;
  *) cargo check --tests 2>&1 | tail -20 ;;
esac
