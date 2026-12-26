# OpenHands supervisor

Engineer Buddy plans tickets, delegates to OpenHands, streams progress, checks the result and reviews it. This is an application-level supervisor, **not a Transformer model architecture**. It is experimental and is **not production-ready** for unattended CI or multi-user hosting.

## Preferred: SDK with per-action approval

Install compatible `openhands-sdk` and `openhands-tools` separately in a Python environment (the repository does not install or require them). Configure `LLM_MODEL`, `LLM_API_KEY` and optionally `LLM_BASE_URL` for that SDK. Providers may charge; an operator may use a compatible free or local provider. Set `OPENHANDS_SDK_PYTHON` to that environment's Python executable when it is not the default `python3`.

In Buddy's original TUI, at a clean Git repository root:

```
/supervise --allow-unisolated-sdk Implement the feature and its tests
```

Or in an interactive terminal:

```
buddy supervise "Implement the feature and its tests" \
  --verify-cmd "npm test" --allow-unisolated-sdk
```

The SDK uses `AlwaysConfirm` and previews complete pending action JSON before execution. Only an explicit `yes` approves; denial, EOF, ambiguous responses, unavailable approval, overlarge previews, malformed protocol and cancellation fail closed. Multiple actions in a pending batch are approved or denied together. Ctrl+C denies a pending action; Esc cancels the run. The CLI refuses SDK mode without an interactive terminal. After worker execution Buddy independently runs the operator's test command and reviews the changed files. The reviewer must cite an exact quote present in the supplied diff; this detects nonexistent citations, **not** false conclusions or missing tests.

The SDK process uses a temporary HOME and an environment allowlist containing PATH, locale, and explicitly configured `LLM_*` variables; other inherited variables are not passed directly. **This is not isolation**: local actions can access the host filesystem and network, and model credentials are available to the SDK process and may be inherited by its child tools. Terminal commands, tests and MCP servers execute arbitrary code. Approval is not an operating-system sandbox. Run only in an externally isolated, disposable environment with restricted egress and no valuable secrets. Per-action confirmation does not mediate SDK setup, background processes, MCP server initialization, or effects after an approved action. Never use this local mode for untrusted tenants or privileged unattended runners.

The SDK also has a separate experimental Linux-namespace worker described below. A hardened container/VM backend with independently validated security and cgroup resource limits is **not implemented**; unsupported worker modes fail closed. Do not mistake a disposable Git checkout for a sandbox. The current integration was probed against SDK 1.21.0 with a real provider: a denied file creation did not create the file, and an approved file creation did. Those probes are not a security audit or a guarantee for other SDK versions.

## Plan, verification and limits

Buddy requests up to six dependency-ordered tickets, each with an acceptance criterion. The planner is instructed to keep every ticket compatible with the verification command, but a model can still create contradictory or unverifiable criteria. After each worker ticket, the operator's verification command runs; Buddy reviews the bounded cumulative diff and untracked text files. A failed check or rejected review is retried up to the configured limit. Worker failure blocks dependent tickets. Finally verification and review run again against all acceptance criteria. A failed or unavailable review never becomes approval. The TUI lists ticket statuses, attempt counts, actual check outcomes and missing final checks.

Model review can still be wrong, and passing tests alone do not establish all functional or security requirements. The worker's reported text and raw tool results are not shown in the TUI; the live stream shows event categories and tool names only. An exit status or an approved model review is not human approval. Changes remain in the checkout: inspect them and independently validate the result before use. Verification executes repository code and is not isolated. The current system does not automatically run browser, security or acceptance-specific tests unless the operator configures them in the verification command; a model may be unable to establish a criterion and should reject it.

## Offline verification (opt-in, Linux)

On Linux with `bubblewrap` and `prlimit` installed and kernel user/network namespaces enabled, use `--offline-verify` in the CLI or place it first in the TUI command:

```
/supervise --offline-verify --allow-unisolated-sdk Implement the feature
```

```
buddy supervise "Implement the feature" --verify-cmd "npm test" \
  --allow-unisolated-sdk --offline-verify
```

Each verification runs in a new bubblewrap network namespace on a private copy of tracked and non-ignored untracked working-tree files; changes in the test copy are discarded. Git metadata, ignored files, host HOME and inherited environment are not copied; paths recognized as secrets or Buddy state and all symlinks are refused. The sandbox gets read-only `/usr`, a small temporary filesystem, limited per-process address space/file size/file descriptors, a wall-clock timeout and a fresh environment. Failure to start or configure the sandbox fails the check; there is no automatic host-execution fallback. Only Linux systems with a compatible `/usr` layout and bubblewrap supporting `--disable-userns` are supported. An unavailable runtime or unsupported kernel causes failure, not a weaker sandbox.

This provides **limited verifier isolation only**, not OpenHands worker isolation. The SDK and its approved actions still run on the host in this mode and can access the real checkout, host filesystem, network and SDK credentials. No VM or cgroup-level total process, disk, CPU or memory limits are provided, `/usr` is shared read-only, and this Linux namespace setup has not undergone a security audit. It is not intended for hostile multi-tenant workloads. Snapshotting is not atomic against a concurrently changing checkout. Inspect the data and use a disposable OS/VM even when offline verification is enabled.

Tests needing network, Git history, symlinks, ignored dependency directories or secret files will fail or behave differently; provision trusted build tools in `/usr` and design offline checks accordingly. The verification command's output and reviewed diff may be sent to the configured model provider. The sandbox does not prevent secrets deliberately included in ordinary source files from being copied or printed. Resume requires the same verification mode.

**SDK security note:** [CVE-2026-112346](https://www.vulncheck.com/advisories/openhands-software-agent-sdk-unauthenticated-sandbox-agent-server-rce) describes unauthenticated access to affected DockerWorkspace/Apptainer agent servers. The OpenHands [1.52.0 release](https://github.com/OpenHands/software-agent-sdk/releases/tag/v1.52.0) changes Docker port publication to loopback; independently verify authentication, exposure and runtime configuration. The older SDK used for the local-action probe did not start DockerWorkspace or an agent server. This project does not enable either launcher.

## Experimental isolated SDK worker (Linux)

This opt-in mode runs SDK actions inside a Bubblewrap user, PID, mount and network namespace, on a private copied workspace. **It is experimental, not independently security-audited, and not suitable for hostile multi-tenant workloads.** The kernel is shared with the host, `/usr` and the selected Python/SDK environment are mounted read-only, and there is no cgroup-level total process, memory, CPU or disk quota. Use an externally isolated disposable VM or similarly strong boundary for untrusted tasks. The supervisor itself and its model provider remain host processes.

Requirements: Linux, compatible user/network namespaces, `bubblewrap` with `--disable-userns`, `prlimit`, `/usr/bin/socat`, and a trusted, dedicated SDK virtual environment whose files and Python base are not under `/tmp`. Set `OPENHANDS_SDK_PYTHON` to that environment's Python executable. Set `LLM_MODEL` to `openai/<model>`, `LLM_API_KEY`, and an explicit HTTPS `LLM_BASE_URL` for an OpenAI-compatible provider. This mode does not inherit arbitrary provider configuration, does not support local HTTP providers, skills or MCP, and may not work with every SDK or provider. Preflight failure stops the run rather than falling back to a host worker.

```
/supervise --experimental-isolated-sdk Create the requested feature
```

```
buddy supervise "Create the requested feature" --verify-cmd "npm test" \
  --experimental-isolated-sdk
```

Action approvals remain required. A separate approval displays the full before/after text before a staged change is promoted to the real checkout. Promotion currently supports **exactly one changed UTF-8 file per ticket**, up to 12 KB, with an existing parent directory. Deletions, multiple files, binaries, symlinks, protected paths and executable-bit changes are refused. The planner is told these constraints but may still make an unsuitable plan. Verification is automatically the offline copied-workspace verifier described above. Ignored dependencies and Git metadata are unavailable to the worker and verifier. For projects needing those, install trusted tools in the runtime image or use a stronger external environment; do not expect network installs to work.

The worker gets a placeholder token, not the provider key. A host-side Unix-socket proxy forwards OpenAI chat completions only to the configured HTTPS provider/model, inserts the real key, rejects redirects and limits requests and response size. Provider requests can still contain workspace data and incur charges; the worker can call the proxy directly, so request caps are not a monetary budget and do not prevent exfiltration to the configured provider. The selected SDK/Python runtime directories are exposed read-only to sandbox actions; use clean, trusted runtime directories without secrets. Files in the copied project can themselves contain secrets even when filenames do not match known secret patterns. Supervisor review can also send diffs and test output to its provider.

Promotion checks for detected changes to the target and rechecks the preview after approval; it is not race-free against a concurrent process modifying checkout paths. Stop other writers during a run. An approved terminal action can execute arbitrary commands *inside* the namespace and access the model proxy. Sandboxing and approval do not eliminate kernel vulnerabilities, prompt injection, malicious dependency behavior or a compromised SDK/runtime. No published ports or OpenHands DockerWorkspace agent server are used.

Testing so far includes a real SDK worker and provider creating and promoting a file, plus namespace tests using a simulated SDK protocol process that checked isolation from a host marker, an inherited secret and a host localhost service. A later live original-TUI run completed a one-file addition task using the real SDK, automated approvals in a disposable fixture, offline verification and final review; an earlier attempt was incomplete because of a redundant ticket. These checks are limited demonstrations, not a security audit. The sandbox has not had an adversarial security audit.

[CVE-2026-112346](https://www.vulncheck.com/advisories/openhands-software-agent-sdk-unauthenticated-sandbox-agent-server-rce) affects older DockerWorkspace/Apptainer server configurations. This mode does not use those launchers. If you deploy them separately, consult the advisory and the [OpenHands 1.52.0 release](https://github.com/OpenHands/software-agent-sdk/releases/tag/v1.52.0) and independently verify authentication and network exposure.

## Recovery (opt-in)

Start with `--persist` in the CLI, or `/supervise --save --allow-unisolated-sdk <task>` in the TUI. Buddy stores `.buddy/supervisor-run.json` and an exclusive `.buddy/supervisor-run.lock` (ignore `.buddy/` in Git). To resume, use `--resume` in the CLI or `/supervise --resume --allow-unisolated-sdk <same task>` in the TUI. The same task, verify command, worker mode and capability selection are required. Before resuming, Buddy checks the saved Git HEAD and tracked/untracked text changes against the checkpoint, retains approved tickets, and resets unfinished ones to pending. A changed, unsupported or incomplete workspace refuses resume; inspect it manually. Stop any prior process first. If a crash leaves the lock file, remove it **only after verifying the previous process and its children have stopped**. A new run refuses to overwrite an existing checkpoint; archive/remove it deliberately first.

The state contains task, ticket descriptions and review reasons. Protect it as potentially sensitive; no transcript encryption or fsync durability is provided. The fingerprint excludes ignored files and is not race-free. A crash during a worker action can leave the workspace different from the last checkpoint, in which case resume is deliberately refused. Checkpoints and locks do not establish multi-user isolation.

## Skills and MCP (CLI, explicitly selected)

`buddy supervise --list-capabilities --dir PATH` lists available skill names and project MCP server names without starting servers. Select capabilities on an SDK run with repeatable `--skill NAME` and `--mcp NAME`; Buddy shows the full selection and requires an explicit `yes` **before** starting the SDK. Only selected skills are appended to the worker's task as guidance. Skills that declare tool restrictions are refused because this adapter cannot enforce those restrictions. At most five skills and three MCP servers can be selected.

Only explicitly selected local stdio MCP servers from `.buddy/mcp.json` are passed to the SDK; remote URLs and server-specific environment entries are rejected. Starting a selected MCP server executes its configured program before per-tool action approval, so only select a server you trust. It can access the host, network and SDK credentials; approval prompts are not a sandbox. An approved SDK MCP call was observed using the repo's local echo-server fixture, but broad MCP compatibility, malicious servers and remote providers have not been validated. Capability selection currently exists in the CLI, not the TUI.

Example (interactive, and only in an isolated environment):

```
buddy supervise --list-capabilities
buddy supervise "Implement the task" --verify-cmd "npm test" \
  --allow-unisolated-sdk --persist --skill my-trusted-skill --mcp my-trusted-server
```

## Legacy CLI

`--allow-openhands-autoapprove` (or `/supervise --allow-openhands-autoapprove <task>`) explicitly opts into the separately installed legacy CLI. Its headless mode approves **every** action and is not actively maintained, according to [OpenHands' documentation](https://docs.openhands.dev/openhands/usage/cli/headless). It has no per-action gate; Buddy's review is after execution. Use only for backwards compatibility in an externally isolated environment. Skill/MCP selection through Buddy is SDK-only. Existing CLI behavior remains available, but is not a production security boundary.

For the maintained SDK's confirmation API, see [OpenHands security documentation](https://docs.openhands.dev/sdk/guides/security). For workspace architecture see [OpenHands workspace documentation](https://docs.openhands.dev/sdk/arch/workspace).
