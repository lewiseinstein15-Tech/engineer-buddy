# Intelligence architecture: audit and incremental upgrade

## Research and scope

Z.ai's [GLM-5.4 announcement](https://z.ai/blog/glm-5.4) describes a model that runs 28 shared layers twice, with learned per-token gated residual updates, cross-loop shared sparse KV plus an independent sliding window, and reused sparse-attention indices. It presents generalized coding and improvements in vision as drivers of applications in video, games, 3D and engineering. The article explicitly identifies adaptive numbers of iterations as future research, not an established GLM-5.4 feature. The announcement notes that marathon thinking can occur. These are vendor claims; this project has not independently evaluated them.

This implementation operates **outside** the model: it does not implement, reproduce or access neural hidden states, learned gates, KV caches, attention indexes, model weights or adaptive per-token compute. An advisory model review and ordinary content-based caches are engineering analogies only. Nothing here establishes a GLM-level capability or equivalence.

## Original architecture audit (source, not assumed features)

| Area | Existing implementation and limitations |
|---|---|
| Reasoning and execution | `src/agent/chat.js` is the interactive JSON tool loop; `src/agent/agent.js` is a separate bounded ReAct loop for skills and subagents. Neither originally independently reviewed final answers. |
| Providers | `src/brain/router.js`, `src/brain/index.js`, and `src/brain/gateways/` implement keyless gateway adapters, fallback, circuit breakers, context limits, optional local Ollama and image-capability routing. `src/brain/effort.js` prioritizes operator-declared tiers; quality is not measured by the router. |
| Tools and permissions | `src/tools/local.js` and the other `src/tools/` modules implement filesystem, shell, test, web, Git, browser, database, MCP and more; `src/permissions.js` and chat approval checks control risky operations. Capability depends on installed tools, configuration and authorization. |
| Memory | `src/harness/scaffold.js`, `src/learn.js`, `src/lessons.js` store project context and experience. Experience recall uses a weighted token index and excludes lessons already injected by recency. Originally it rebuilt the index on every recall. |
| Context | `chat.js` uses character budgets, model-generated compaction, task and todo anchors, and a bounded image side store. The repo map (`src/agent/repomap.js`) is a TTL-cached orientation hint, not authoritative filesystem state. |
| Planning / long horizon | The todo tool maintains dependent items; `src/agent/orchestrator.js` persists the todo plan, chooses unblocked items, bounds turns, and optionally runs an operator-declared/project test command. Originally it blocked failed items; it now supports opt-in bounded repair retries after verification failures. A preexisting done item is not necessarily verified by the orchestrator. |
| Recovery / rollback | Protocol repair, context overflow retry, provider fallback and timeouts exist. `src/agent/checkpoints.js` snapshots supported filesystem edits for manual `/rewind`; it does not capture arbitrary shell edits and skips large files. |
| Vision | Images are sent through the common chat representation and prioritized toward gateways declaring vision. A non-vision gateway receives an image-omission note. This is not native video understanding or guaranteed visual verification. Browser/computer tools have environment-specific dependencies. |
| Code and repository | Repo map, local reads/searches, write tools, shell and test tools can support implementation and verification. Available executables and approval policy determine whether simulations, graphics, CAD, games, or video workflows can actually run. There is no bundled general CAD/video engine. |
| Retrieval / cache | Weighted lesson retrieval, TTL repo map, documentation cache, and gateway-specific routing state already exist. They are application caches, not model KV caches. |

## Implemented incremental architecture

```text
User → existing chat planner / bounded tool loop → candidate answer
          │           │                               │
          │       permission gates + tools             ▼
          │       checkpoints (supported edits)    optional advisory reviewer
          │           │                               │ separate router call
          │           └─ observations ────────────────┤ bounded transcript
          │                                           ▼
          └──────── normal gated loop ◄── evidence/confidence/action gate
                      + final advisory check         (bounded passes)

Experience file ─ fresh content comparison ─ indexed recall + query-score cache
Docs ─ bounded TTL/cache key ─ lookup       Repo-map cache ─ mutation invalidation
```

`src/agent/refinement.js` classifies task complexity using a simple length/keyword heuristic and reviews candidates only for selected complex tasks. It validates `preserve`, `modify`, `replace`, and `investigate` actions; non-preserve actions need a concrete issue, an evidence string, and a model-provided confidence above the configured threshold. Critiques are *not* proof: confidence is uncalibrated and the evidence string is not independently authenticated. The reviewer has no tool access. A non-preserve critique returns control to the existing chat loop, which can use tools only through the usual caps, restrictions and approvals; it never directly executes a review's suggested action. Failed/malformed review preserves the candidate, which remains unverified. Review stops on budget exhaustion or an unchanged consecutive candidate. A changed final candidate gets at most one additional advisory final check, without another correction cycle. If the final check reports a problem or is unavailable, a warning is appended to the answer; this is not a deterministic proof of correctness.

The separate review call can use an operator-specified gateway chain and falls back under the existing router policy. It may still use the same underlying model, so independent judgment is not guaranteed. The user's explicit router pin takes precedence. Reviewer calls count in the existing usage ledger; usage is provider-reported where available, otherwise estimated. Plan mode is excluded so that reviews cannot bypass the approved-plan workflow. Image review is separately opt-in with `vision: true`: the reviewer gets up to two actual images and requires a gateway declaring vision; it will not silently fall back to text-only. A declaration is not proof that every model behind a gateway can see. Ordinary image turns now warn when the answering gateway had to omit the images. The `inspect_image` tool can attach an existing screenshot or other supported image during the same chat turn. It requires approval unless the operator explicitly allows it through policy or yolo; it fails closed when no approval handler is present and refuses ambiguous approvals. Files are capped at 5 MB, format headers and paths are checked, and no base64 is written to the chat transcript or tool events. Up to two images may be attached per turn, counting user attachments. Bytes still leave the machine for the chosen provider, and image content may contain sensitive information or prompt injection. This does not implement video decoding or automatic screenshot capture. Abort is checked before and after a review, not during its in-flight network request.

Enable explicitly in project `.buddy/settings.json` (or user settings):

```json
{
  "chat": {
    "providerRoles": {
      "primary": ["kilo"],
      "planning": ["llm7"],
      "coding": ["llm7"],
      "vision": ["kilo"],
      "specialized": ["kilo"]
    },
    "refinement": {
      "enabled": true,
      "maxPasses": 1,
      "threshold": 0.7,
      "vision": false,
      "verificationChain": ["llm7", "kilo", "pollinations", "duckai"]
    }
  }
}
```

`providerRoles` is optional; its lists are operator-declared gateway preferences, not claims of model specialization. The `planning`, `coding`, `vision`, `specialized` and `primary` roles are assigned by a small pre-call heuristic. Unlisted configured gateways remain in the fallback chain, and an explicit user pin stays first; normal vision routing can reorder for image compatibility. An absent role leaves the existing tier policy unchanged. The reviewer uses the separate `verificationChain`. The same gateway or underlying model can serve several roles.

Default review is off. `maxPasses` defaults to 1 and clamps to 0–3; after a correction there can be one additional final-review call; `threshold` defaults to 0.7 and clamps to 0–1. Omit `verificationChain` for the router's default. Chains must contain actual configured gateway names; the router filters invalid names and applies its normal fallback policy. A custom chain changes where task text, candidate and recent transcript (bounded to 8,000 characters) are sent: enable it only when those providers are trusted with that data. Extra calls increase latency and resource usage. The current classifier is heuristic and may misclassify tasks.

Other implemented changes:

- Recall reads the experience file on every request, compares full contents (including same-size edits), and reuses the unchanged index and query scores. At most four stores and 32 queries per store are retained; source files over 1 MiB are not cached. Deletion invalidates the cache. Exclusion and threshold filtering still run per call. Parsing still reads the full file before its existing bounded-tail parser; this is not a streaming large-file solution.
- Docs cache keys include the requested size and expire after one hour; the repo map is invalidated after executed risky/dynamically risky tools and shell calls, including partial failures. External edits and tools not declaring risk still rely on its existing TTL/manual refresh.
- Repository path containment rejects sibling-prefix traversal and symlink escapes, including dangling links. This path check is not an OS sandbox or a race-free filesystem boundary; a concurrently replaced symlink can still create a TOCTOU race.
- `buddy run-auto "task" --resume-in-progress` explicitly resets adopted in-progress tasks to pending after an interrupted run. Use this only after stopping the earlier process: there is no cross-process run lock. Orchestrator todo writes use temporary-file-and-rename replacement, but no fsync durability guarantee; other todo writers may still write directly. Retry counts and diagnostic tails remain in memory and reset on a new process.
- `buddy run-auto "task" --repair-turns 1` can retry a failed verification once per item (configurable 0–3, default 0), within the total turn budget. The retry receives the capped failure tail as untrusted data and uses the existing gated turn; dependents remain blocked until verification passes. Failures and retries are persisted as todo notes. This is not automatic rollback: shell changes remain outside checkpoint coverage. The library additionally checks an optional abort signal between operations. Completed turns without a verifier no longer count as verified, and in-progress items count as remaining. The autonomous verify timeout flag now recognizes Node's `ETIMEDOUT`. Prior work in this workspace fixed test-runner filtered counts, nonzero exits, pytest summaries, empty reruns and Node 20's optional SQLite tests.

## Actual tests and reproducible measurements

On Node v20.20.2, `npm test` after the upgrade: **1,613 tests, 1,609 passed, 0 failed, 4 skipped**, 79.6 s. Three skips are SQLite integration tests requiring Node 22.5+; one pre-existing skip remains. `node --test test/refinement.test.js test/v052.test.js test/orchestrator.test.js` and other focused tests were run during development. The tests exercise the real chat control flow with scripted router responses, including denial of a risky tool, cache invalidation, malformed reviews, termination and path escapes. They do not prove LLM quality. No paid dependencies were added.

Run `node scripts/intelligence-benchmark.mjs` to reproduce the offline microbenchmark. On this workspace, one run produced:

| Synthetic scenario | Baseline | Review enabled |
|---|---:|---:|
| Greeting: correct / calls / estimated tokens in+out | yes / 1 / 297+8 | yes / 1 / 297+8 |
| Scripted math correction: correct / calls / estimated tokens in+out | no / 1 / 304+7 | yes / 4 / 1025+42 |
| Scripted math wall time | 0.220 ms | 0.938 ms |

The mock deliberately outputs an incorrect answer, a critique, then the correction. This measures control flow and overhead only; it **does not measure** real arithmetic competence or demonstrate an accuracy gain. Calls are instantaneous scripts, so these latency figures are not provider latencies. Token numbers are character-based estimates, not model-reported usage. For 100 repeated recalls over 400 synthetic entries, fresh-read-and-rebuild baseline took 192.014 ms versus 2.383 ms with cache (including fresh disk reads); one local run, not a general performance guarantee. Whole-process RSS after the run was 70,995,968 bytes; it is not a per-feature memory delta. Measurements vary by machine.

### Small live-provider comparison (actual results)

Run `node scripts/live-intelligence-benchmark.mjs <output.json>`. The recorded result is [intelligence-live-results.json](intelligence-live-results.json): one independent run per case and mode, using the configured keyless fallback chain and disposable directories. Only filesystem tools were exposed; no model-generated code was executed. Counts below include **successful model calls only**, not failed provider attempts. Token counts were reported by the answering provider. These are not enough samples for a statistical comparison.

| Case | Baseline | Review enabled |
|---|---|---|
| Greeting | pass, 22.467 s, 1 call, 621+14 tokens | pass, 16.285 s, 1 call, 621+14 tokens; no review for simple task |
| Arithmetic | unavailable, 15.675 s, 0 successful calls | answer contained 49, 37.410 s, 1 successful call, 636+64 tokens; reviewer unavailable |
| Two-file JSON edit | unavailable, 15.600 s, 0 successful calls | incomplete after 36.888 s, 1 successful call and 1 tool call; provider failure |

Kilo timed out, llm7 and Pollinations were rate-limited on several calls, and Duck.ai's handshake failed. Arithmetic is scored by the presence of the expected number, not by semantic proof of the full response. The live result does **not** show an improvement from review: its math reviewer was unavailable and its baseline was unavailable. A separate initial connectivity probe did receive `BUDDY_OK` from llm7, but availability later changed. Final RSS was 72,962,048 bytes, not a per-case resource delta.

### Live vision availability probe

`node scripts/live-vision-probe.mjs docs/intelligence-vision-result.json` sent a generated solid-red PNG with strict vision routing. On 2026-11-27 both reachable gateways rejected image input: Kilo reported no image-capable endpoint for its selected model and Pollinations reported that its selected model did not support images. The [recorded result](intelligence-vision-result.json) is **unavailable**, not a pass. This demonstrates that a gateway-level vision declaration may overstate the currently selected model's ability; no successful real visual interpretation or visual-quality improvement is claimed. The new tool's transmission, approvals and fallback behavior are tested with injected gateways, not a live vision model.

The deterministic tests include a **real local verify subprocess** that fails, receives a fixture repair on the retry, and passes; they also test bounded failure and an actual timeout. That exercises orchestration, not autonomous reasoning by a live model. The live repository case inspects and edits JSON only; it is not a complex software build or a long-horizon completion benchmark. There are no live measurements of complex coding, error recovery, visual reasoning, scientific simulation, 3D/CAD, game/video generation, or long-horizon completion. Accurate success rates and before/after comparisons for those categories remain unavailable. The existing project benchmark offers additional live build/recovery dimensions but was not run here; it would not by itself be a controlled old-vs-new comparison.

## Remaining work / recommended next steps

1. Repeat the live-provider benchmark with stable availability, multiple runs, controlled provider/model selection and isolated execution. Add complex coding, tool accuracy, error recovery and long-horizon cases, collecting reported tokens, latency, success and resource deltas. The single sample above is insufficient.
2. Add stronger deterministic evidence checks and optional distinct-provider enforcement; a separate call can still use the same model and the final check remains advisory. Never assume confidence is calibrated.
3. Extend bounded verify-failure retries to persisted recovery/replanning across process restarts, explicit per-task state and safe dirty-worktree rollback. Preserve manual checkpoints and do not promise rollback of shell actions.
4. Validate vision claims at model level and add safe video frame extraction and artifact inspection when supported. Video, CAD, scientific and 3D workflows require installed tools and separate end-to-end tests; none was demonstrated here.
5. Improve large-file reads, incremental indexing, cache observability, and mutation detection. Consider streaming bounded reads and stronger filesystem containment rather than trusting path checks as a sandbox.
6. Extend optional refinement beyond interactive chat only after testing skill/CI result contracts, performance budgets, adversarial prompts and provider failures.

## File inventory and dependencies

New files: `src/tools/vision.js`, `test/vision-inspect.test.js`, `scripts/live-vision-probe.mjs`, `docs/intelligence-vision-result.json`, `src/agent/refinement.js`, `src/brain/roles.js`, `test/refinement.test.js`, `scripts/intelligence-benchmark.mjs`, `scripts/live-intelligence-benchmark.mjs`, `docs/intelligence-live-results.json` and this document.

Modified: `src/agent/chat.js`, `src/agent/orchestrator.js`, `src/brain/router.js`, `src/index.js`, `src/lessons.js`, `src/terminal/repl.js`, `src/tools/docs.js`, `src/tools/local.js`, `src/tools/repo.js`, `test/orchestrator.test.js`, and `README.md`. Prior bug-fixing work in this same working tree also modified `src/tools/testrunner.js`, `test/testrunner.test.js` and `test/v041.test.js`.

No new runtime or development dependencies; `package.json` is unchanged. The SQLite-specific skips should be rerun under Node 22.5 or newer before release. No commit or remote push was made.
