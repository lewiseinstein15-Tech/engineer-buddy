# Dependencies and interoperability

## 1. The original

Buddy Code (Node) has **zero runtime npm dependencies**. Everything it uses is a
Node built-in: `child_process`, `fs`, `http`/`https`, `readline`, `crypto`,
`os`, `path`, `worker_threads`, `util`. Runtime requirement: Node >= 20.

That matters for this port, because it means the Node implementation's
capability set is exactly "Node's standard library plus the shell". The Rattle
implementation's capability set is "Rattle's standard library plus libc". The
comparison in `09-compatibility.md` is therefore a comparison of those two
libraries, not of two package ecosystems.

## 2. The Rattle implementation

| Dependency | Kind | Version pin | Why |
|---|---|---|---|
| `@rattle//library/std` | Rattle crate (source) | the checked-out compiler tree | `String`, `Vec`, `HashMap`, `fs`, `net`, `io`, `env`, `time`, `sync` |
| `@rattle//library/core` | Rattle crate (source) | same | pulled in by `rattle_binary` (`uses_core = True`) |
| libc (`cc_deps = []`) | system shared library | glibc of the build host | `fork`, `execve`, `pipe`, `dup2`, `poll`, `read`, `close`, `waitpid`, `kill`, `_exit` |
| Bazel 9.x (or Bazelisk) | build tool | Bazelisk v1.31.0 → Bazel 9.4.0 | runs the compiler actions |

There is no package manager, no lockfile and no third-party crate. Rattle's
`library/std/src/third_party/` carries the Rust-compatibility sources the
dialect needs, but they are part of the compiler checkout, not a dependency the
project selects.

## 3. Interoperability mechanisms, by need

| Need | Rattle mechanism used here | Status |
|---|---|---|
| JSON | none in std — implemented in `json.rt` | done, tested |
| HTTP/1.1 client | none in std — implemented over `TcpStream` in `http.rt` | done, tested |
| TLS/HTTPS | none in std | **not available**; `http.rt` refuses https with a named reason |
| Process spawn | `std::os::linux` for `pipe`/`read`/`close`/`dup2`/`exit_group`; `extern "C"` for `fork`/`execve`/`waitpid`/`kill`/`poll`/`signal` in `os.rt` | done; the six that std does not wrap are the crate's whole foreign boundary |
| Filesystem | `std::fs` | done |
| Paths | `std::path` | done |
| Time | `std::time::{Instant, SystemTime}` | done |
| Env | `std::env` | done |
| Threads | `std::thread` (unused: the CLI is single-threaded, which the fork discipline requires) | available |
| Channels / mpsc | **not in std** | not needed by the ported surface; subagents would need a `Mutex<Vec>` queue |
| Crypto / hashing | **not in std** | not needed by the ported surface (Node used `crypto` for token signing and secret masking) |

### 3.1 The syscall boundary, one call at a time

Eleven foreign calls were needed. Each was checked against `std::os::linux`
before deciding whether to keep a declaration, and the decision is per call:

| call | verdict | why |
| --- | --- | --- |
| `pipe` | **replaced** | `linux::pipe` takes eight bytes and states the contract; `spawn::pipe_fds` decodes the pair |
| `read` | **replaced** | `linux::read(u32, &mut [u8])` returns the count and states what it means |
| `close` | **replaced** | `linux::close(u32)`; the raw form's only advantage was a pointer we never needed |
| `dup2` | **replaced** | `linux::dup2(u32, u32)` |
| `_exit` | **replaced** | `linux::exit_group(u8)` returns `!`, which is what the child needs after a failed `execve` |
| `fork` | **isolated** | no wrapper; the child's obligations are about the kernel's copy of our address space, which no Rattle contract can state |
| `execve` | **isolated** | no wrapper; it takes `*const *const c_char` and never returns on success |
| `waitpid` | **isolated** | no wrapper; it writes a raw status word through a pointer |
| `kill` | **isolated** | no wrapper; one call site, SIGKILL after a timeout |
| `poll` | **isolated** | no wrapper for `poll`; `ppoll` exists but needs a `timespec` and a mask, which is more surface, not less |
| `signal` | **isolated** | cannot be wrapped: the handler must become an integer, and Rattle has no function-to-integer cast |

So five moved behind a contract and six stayed. All six live in
`buddy-next/rattle/core/src/os.rt` and nowhere else; `spawn.rt` and `signals.rt` import from it.
The count is not a claim of verification — it is the size of the surface that a
verdict would still have to assume — and `buddy-next/scripts/rattle-prove.sh` prints it.

## 4. The TLS gap, stated precisely

Every default gateway in the original configuration is HTTPS. Rattle's standard
library has no TLS implementation and no crypto primitives, so this port cannot
reach those gateways as written.

Three honest options, in order of preference:

1. **A plain-HTTP gateway.** `ollama` at `http://127.0.0.1:11434` is a supported
   gateway in the original config and needs no TLS. `buddy doctor` probes it.
   This is the path the port uses by default.
2. **A TLS terminator in front of the API.** Run a local proxy that speaks
   plain HTTP to the agent and HTTPS upstream. No Rattle change; the gateway
   `baseUrl` points at the proxy. Nothing in this repository claims to have
   tested it.
3. **OpenSSL through FFI.** `cc_deps = ["-lssl", "-lcrypto"]` plus
   `extern "C"` declarations for `SSL_CTX_new`, `SSL_new`, `SSL_set_fd`,
   `SSL_connect`, `SSL_read`, `SSL_write`. This is possible — the FFI README
   documents `cc_deps` for exactly this — but it makes the crate depend on a
   library whose contracts are axioms, and it adds a large foreign surface to a
   project whose point is a small one. Not implemented here.

The port does not silently fall back to another language for HTTP. `http.rt` is
a real client; it refuses the one scheme it cannot implement.

## 5. Build-time interoperability

`rattle_binary` with `cc_deps = []` builds through the "hosted" path: the
compiler emits an image, links libc, and produces a Linux executable. Because
`spawn` declares foreign imports, the binary's verdict is conditional
(`axioms = ["spawn"]`), and the crate's other modules keep their proofs.

## 6. What a future module would need

If the port grows to subagents (the original's `agent/subagents.js`), it needs:

- A work queue: `Mutex<Vec<Task>>` from `std::sync` plus `std::thread::spawn`.
  Both exist.
- Result collection: `Mutex<Vec<Result>>`. Exists.
- Cancellation: an `AtomicBool`. `std::sync::atomic` exists.

Nothing in that list requires new FFI. If it grows to MCP, it needs a JSON-RPC
framing layer over the existing `spawn` + `http` — also no new FFI, but a
substantial amount of code.
