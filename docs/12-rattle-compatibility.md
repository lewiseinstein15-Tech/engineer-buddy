# What the Rattle compiler accepts, against what the port uses

Two questions are answered here, and they are not the same:

1. Does the port cover the original's features? That is `09-compatibility.md`.
2. Can the Rattle *compiler* build that port? (This page.)

Status marks: **works** = checked against the compiler's library or source;
**absent** = the library has no such API and the port must change. Every row
below is now confirmed by an actual native compile of the whole port: the crate
built, linked and ran, so the only things that had to change are the two rows
marked *absent* and the function-pointer row.

## Language

| Feature | Status | Note |
|---|---|---|
| `#![dialect(Rust)]` | works | the port is written in this dialect; `?`, closures, `impl Trait`, `match`, iterators, `unsafe` |
| `#[derive(Clone, Copy, Default, Drop, Eq, Hash, Ord, PartialEq, PartialOrd)]` | works | built into the compiler (`resolve/src/macros.rt`) |
| `#[derive(Debug)]` | works | a macro derive in `std` |
| `static X: AtomicUsize = AtomicUsize::new(0)` | works, with `const_eval` | `signals.rt` uses it |
| `unsafe extern "C" { fn ..; }` | works | needs an image built with `cc`; see `11-native-build.md` |
| `safe fn` inside an `unsafe extern "C"` block | works | the prover takes it as the whole contract: nothing may be assumed about the result, and nothing about the arguments is required. `os.rt` uses it for `kill` and `signal` |
| `requires { ⊤ }` on a foreign `fn` | works | the honest form for a raw-pointer ABI: the crate claims nothing about when the call is legal. `fork`, `execve`, `waitpid` and `poll` use it, and the whole-crate report went from "6 foreign functions block a verdict" to "0" |
| a foreign `fn` with no contract | refused | "cannot prove that this call to a foreign function is safe" — a `safe` or a `requires` is needed for every one |
| `static mut`, `union`, `#[repr(packed)]`, `#[repr(C)]` enums, `asm!`, `core::arch` | **absent** | the port uses none of them |
| statics inside `extern` blocks, `#[link]`, `GlobalAlloc` | **absent** | the port uses none |
| proc macros, build scripts, a package manager | **absent** | the port has a hand-written `build.sh` and no proc macros |

### What a hook in a static cost

The first approval gate kept its approver in a process-wide
`static APPROVER: AtomicPtr<Approver>`, because Rattle has no cast from a
function to an integer and `AtomicPtr` is the only atomic that can hold one.
That shape works — the port built and ran with it — and it was replaced anyway,
for two reasons that the compiler made visible:

1. `AtomicPtr` costs `unsafe`: `Box::into_raw` to store, `*const` to load, and
   `Box::from_raw` to free the old one on replacement. Freeing the old box while
   another thread is inside the hook that loaded it is a use-after-free, and
   nothing in the language prevents it.
2. The `unsafe` block sat in the closure of `tools` and `agent`, so both modules
   failed `theorem` with *no rule proves this statement: this makes or follows a
   raw pointer*.

The approver is now a field on `Dispatcher<'a>` — `Option<Approver>` — passed
down from the session. No allocation, no pointer, no static, and the two modules
are proved. The lesson generalises: in Rattle a hook is cheaper to hold in a
value than in a global.

## Standard library, as the port uses it

| API | Status |
|---|---|
| `fs::read_to_string`, `fs::write`, `fs::create_dir_all`, `fs::remove_dir_all`, `fs::remove_file`, `fs::read_dir`, `fs::metadata`, `fs::exists` | works |
| `env::args`, `env::var`, `env::temp_dir`, `fs::current_dir`, `fs::set_current_dir` | works |
| `io::stdin`, `BufRead::read_line`, `io::stdout().write_all`, `io::Error` | works |
| `net::TcpStream::connect` | works (`buddy-next/rust/buddy-net/tcp.rt`) |
| `collections::HashMap` with `entry().or_insert_with` | works |
| `time::Instant`, `thread`, `sync::Mutex`, `sync::atomic::*` | works |
| `str::split`, `split_ascii_whitespace`, `split_once`, `trim`, `starts_with`, `ends_with`, `find`, `rfind`, `parse`, `chars`, `lines`, `strip_prefix` | works |
| `Iterator`: `map`, `filter`, `filter_map`, `enumerate`, `take`, `skip`, `rev`, `find`, `position`, `fold`, `any`, `all`, `collect`, `sum`, `min`, `max`, `zip`, `chain`, `flat_map`, `step_by` | works |
| `[T]::sort_unstable_by`, `[&str]::join` | works |
| `String::from_utf8_lossy` | works |
| `str::split_whitespace` | **absent** (only `split_ascii_whitespace`) — the port now uses the ASCII form in 2 places |
| function-to-integer cast, `f as usize` | **absent** — `signals.rt` holds a boxed `AtomicPtr` instead; `approval.rt` keeps its approver in a struct field and needs neither |
| a `fn(..)` parameter in an `extern "C"` declaration | works — `signal(signum, extern "C" fn(i32))` compiles and the handler fires |
| `AtomicPtr<T>`, `Box::into_raw`, `Box::from_raw`, `ptr::null_mut` | works |
| `[T]::sort_by` | **absent** (only `sort_unstable_by`) — the port uses `sort_unstable_by` |
| `std::process::Command`, `std::process::Child`, `wait` | **absent** — the library "can't start a process" |
| `std::os::unix::*` process extensions | **absent** |
| `fs::File` + `BufReader` over a file | works — `std/src/fs/file.rt`; the port reads whole files with `read_to_string` |
| `env::set_var` | **absent** — `env::var` and `var_os` exist; mutation is not in `env.rt`, so the port never sets one |

## The one architectural consequence

The shell tool is the heart of a coding agent: every `bash` call, every test
run, every `git` command goes through it. Rattle's library has no way to start a
process, so the port does what the language's own documentation describes for
this case: it declares the system calls it needs, and everything above them —
timeouts, output caps, the approval gate, the digest the model sees — stays in
Rattle.

The declaration is smaller than it first was. `std::os::linux` does wrap five of
the eleven calls, and each wrapper carries a contract that names its syscall, so
those five are calls into proved code rather than axioms:

| call | through | what the wrapper takes |
| --- | --- | --- |
| `pipe` | `linux::pipe` | eight bytes, which `spawn::pipe_fds` decodes into the pair |
| `read` | `linux::read` | a file descriptor and a `&mut [u8]` |
| `close` | `linux::close` | a file descriptor |
| `dup2` | `linux::dup2` | two file descriptors |
| `_exit` | `linux::exit_group` | a status, and it returns `!` |

What is left is six lines in `buddy-next/rattle/core/src/os.rt`, and no other file declares a
foreign function: `fork`, `execve`, `waitpid`, `kill`, `poll`, `signal`. None of
the first five is among the syscalls `std::os::linux` generates, and `signal`
cannot be wrapped at all: Rattle has no cast from a function to an integer, so
the handler is declared as `extern "C" fn(i32)` and the ABI supplies its
address.

The cost is documented by the compiler's own docs, not by me: "A program that
calls a foreign function takes its contract as an axiom, and no theorem covers
its executable." So Buddy Code's *binary* cannot be a proved executable, no
matter how much of it is Rattle. Its pure subsystems can still carry contracts
and be checked — the protocol parser, the permission policy, the glob matcher,
the diff, the repo map — and that is where verification effort belongs.

## Verification, honestly

| Component | What could be proved | State |
|---|---|---|
| `policy::decide` | a denied tool never runs; a read never asks | contracts written and the module proved; the *executable* has no verdict yet (`06-verification.md` §5.3) |
| `protocol::extract_json` | on the corpus, the parsed shape matches the intent | unproved tests only |
| `diff::apply_hunks` | applying a parsed patch to its source yields the target | unproved tests only |
| `repomap` ranking | order is total and stable | unproved tests only |
| everything else | nothing claimed | — |

The Rattle prover has now checked the crate: all twenty-three modules pass,
`theorem` writes the whole-crate theorem, and no foreign declaration blocks it.
What is still refused is a proved *executable*:
`error: this step's executable has no verdict, so it needs --unproved`. That is
build plumbing, not proof — a verdict links the theorems of the seven crates
below, which this port does not build, and names the six `extern "C"`
declarations in `os.rt` as axioms (`06-verification.md` §5.3). Every function of
this crate has a theorem; the binary has none.
