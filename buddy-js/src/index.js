#!/usr/bin/env node
// index.js — Engineer Buddy CLI.
//
// LOCAL (Buddy Code — like Claude Code, keyless brain):
//   engineer-buddy                    interactive session in this directory
//   engineer-buddy -p "task"          one-shot autonomous task (headless)
//   engineer-buddy init               scaffold the .buddy/harness surface
//
// GITHUB SKILLS (CI, keyless):
//   engineer-buddy pr-review     --repo O/R --pr N        autonomous PR review
//   engineer-buddy fix-issue     --repo O/R --issue N     issue → diagnosis → patch → tests → PR
//   engineer-buddy dep-audit     --repo O/R               npm audit → triage → tracking issue
//   engineer-buddy triage        --repo O/R --issue N     classify + label + first-response
//   engineer-buddy release-notes --repo O/R [--since TAG] draft notes from merged PRs
//   engineer-buddy doctor                                 probe every gateway
//   engineer-buddy ask "prompt"                           one-off brain query
//
// Exit codes: 0 = handled (success, skip, or graceful failure — the buddy is a
// non-blocking citizen and must never break CI), 2 = usage/config error.
import { loadConfig } from './config.js';
import { buildRouter } from './brain/index.js';
import { runDoctorChecks, renderDoctorChecks, renderBrainBudget } from './doctor.js';
import { GitHubClient } from './tools/github.js';
import { LocalRepo } from './tools/repo.js';
import { runPrReview } from './skills/pr-reviewer.js';
import { runIssueFix } from './skills/issue-fixer.js';
import { runDepAudit } from './skills/dep-auditor.js';
import { runIssueTriage } from './skills/issue-triage.js';
import { runReleaseNotes } from './skills/release-notes.js';
import { startRepl, runOneShot, VERSION } from './terminal/repl.js';
import { runAutonomous, detectVerifyCmd, planPrompt, focusPrompt, runVerify } from './agent/orchestrator.js';
import { appendEvent } from './eventslog.js';
import { runSupervisedTask } from './agent/supervised-run.js';
import { selectSupervisorCapabilities, discoverSupervisorCapabilities } from './agent/supervisor-capabilities.js';
import { createBuiltinCapabilityRegistry, CAPABILITY_SCHEMA_VERSION } from './capabilities/registry.js';
import { inspectCapabilityFiles } from './capabilities/local-inspection.js';
import { discoverLocalCapabilityMetadata } from './capabilities/local-discovery.js';
import { buildRuntimeCapabilities, renderRuntimeManifest } from './capabilities/runtime.js';
import { runSelfAudit, renderSelfAudit } from './selfaudit.js';
import { scaffoldUserTool } from './toolsmith.js';
import { cmdUpdate } from './update.js';
import { runDiscovery, applyDiscoveries, verifyDiscoveredProvider } from './inference/discovery/index.js';
import { DISCOVERY_SOURCES } from './inference/discovery/sources.js';
import { renderProviders, renderModels, renderProviderDetail, renderDiscovery, renderProbeResults } from './inference/render.js';
import { providerView } from './inference/registry.js';
import { setProviderSecret, clearProviderSecret } from './inference/secrets.js';
import { latestSession, findSession } from './session.js';
import { importSession } from './session.js';
import { startMcpServer } from './mcpserver.js';
import { ensureHarness } from './harness/scaffold.js';
import { createWorktree, worktreeSlug } from './tools/worktree.js';
import { log, warn, setVerbose, truncate, BuddyError } from './util.js';
import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { createInterface as createPromiseReadline } from 'node:readline/promises';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

function tokenFromEnv() {
  return process.env.BUDDY_GITHUB_TOKEN || process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
}

function usage() {
  console.error(`Engineer Buddy v${VERSION} — keyless AI engineering agent ($0/month)

Local coding agent (Buddy Code — like Claude Code, in your terminal):
  engineer-buddy                        interactive session in the current directory
  engineer-buddy --version              print the version and exit (-v works too)
  engineer-buddy -p "task"              one-shot task (risky tools denied; --yolo allows, --safe is stricter)
  engineer-buddy -p "task" --add-dir /abs/path
                                        mount an external directory for this session —
                                        repeatable; address files as "<alias>/relative/path"
                                        (alias defaults to the folder name). Same powers as
                                        .buddy/settings.json permissions.additionalDirectories,
                                        but per-run: nothing persists. Work on a sibling repo
                                        without cloning it in.
  engineer-buddy run-auto "task"        run-until-done (v0.58.0): plan once (todo v2), then
                                        pick the next ready item → ONE focused turn → verify
                                        (npm test, or --verify-cmd) → mark done/blocked → repeat,
                                        until the plan is finished or --max-turns is spent
                                        (default 25). An existing .buddy/todo.json is ADOPTED —
                                        a resumed run continues where it stopped.
                                        --repair-turns 1 permits one bounded retry after a failed verify
                                        (default 0; max 3; still limited by --max-turns).
                                        --resume-in-progress resets interrupted items to pending;
                                        use only after the previous run has stopped.
  engineer-buddy supervise "task"       experimental OpenHands supervisor (see docs/openhands-supervisor.md)
  engineer-buddy capabilities [--category NAME] [--runtime]
                                        curated metadata + live runtime manifest
                                        (tools, roots, sandbox, date, limits)
  engineer-buddy self-audit [--json]    evidence-backed gaps; no edits
  engineer-buddy toolsmith <name> [--install]
                                        scaffold a user tool (staged by default;
                                        --install runs its test first)
  engineer-buddy watch [--json]         watch the workspace (v0.60.0): coalesced change rows
                                        (path + kind — facts only, files are never read);
                                        --debounce ms / --max-events n tune the bounds; Ctrl+C stops
  engineer-buddy --worktree             isolate the run in its own git worktree
                                        (.buddy/worktrees/<slug>, branch buddy/<slug> —
                                        your dirty tree stays untouched; the tree is kept
                                        after exit, the note prints the removal command)
  echo "task" | engineer-buddy -p       pipe the task in on stdin
  engineer-buddy -p "task" -o json      machine-readable output (text | json | stream-json)
  engineer-buddy -c                     continue the newest session in this directory
  engineer-buddy -r <name>              resume a named session (see /rename)
  engineer-buddy --replay [name]        replay a saved session step-by-step, paced from its
                                        own timestamps (space pause · n next · [ ] speed · q quit;
                                        newest session when no name is given)
  engineer-buddy --retrace [name]       time-travel: rebuild a session's file timeline
                                        deterministically (dry run) — --from N --until M
                                        --swap K --set '<json>' swap ONE step's args,
                                        --apply writes the what-if state (checkpoints first)
  engineer-buddy init                   scaffold .buddy/harness/ (systemprompt, guardrails,
                                        MEMORY.md, tool guidance, skills)
  engineer-buddy update [--check]       self-update from the latest git tag
                                        (--check reports only; --force overrides dirty-tree refusal)

In the REPL: /help for commands · !cmd runs your own shell · #note saves to
project memory · Ctrl+C interrupts the running task (twice quits).

GitHub skills (CI):
  engineer-buddy pr-review     --repo OWNER/NAME --pr N [--dry-run] [--repo-dir PATH]
  engineer-buddy fix-issue     --repo OWNER/NAME --issue N [--dry-run] --repo-dir PATH
  engineer-buddy dep-audit     --repo OWNER/NAME [--dry-run] --repo-dir PATH
  engineer-buddy triage        --repo OWNER/NAME --issue N [--dry-run] [--repo-dir PATH]
  engineer-buddy release-notes --repo OWNER/NAME [--since TAG] [--dry-run] [--post-issue N]
  engineer-buddy doctor [--json] [--brain] [--dir PATH]
                                        probe every gateway; --brain prints the
                                        observed local budget without a network call
  engineer-buddy providers [list|show|enable|disable|key|clear-key|verify|probe]
                                        unified free-inference registry: status, auth,
                                        quotas, models, live probes; keys go in on
                                        stdin or in the named env var, never argv
  engineer-buddy models [query] [--provider ID] [--capability vision|tools|...]
               [--free] [--available] [--json]   the merged model catalogue
  engineer-buddy models --select --task coding   show the task-aware chain
  engineer-buddy discover [--apply] [--json]     read public free-model catalogues;
                                        --apply writes UNVERIFIED entries only
  engineer-buddy ask "prompt"
  engineer-buddy benchmark [--dim a,b] [--fast] [--resume]   run THE CONTRACT's seven
                                        dimensions as real scored exercises with
                                        evidence artifacts (.buddy/benchmark/); live
                                        dimensions degrade to honest SKIP offline
  engineer-buddy goals [list|add|enable|disable|remove|run|history|next]
                                        (alias: goal) objectives that wake on a
                                        schedule (.buddy/goals/); schedules:
                                        --every <minutes> | --cron "min hour dom
                                        mon dow" (UTC) | --at "YYYY-MM-DD HH:MM"
                                        (one-shot); 'goals run' is a TICK — the
                                        wake is external (OS cron, Actions cron);
                                        store + history + artifacts record every
                                        run; --dry provably calls no runner; HELD
                                        junk is reported, never scheduled;
                                        'goals edit <id> --allow "Bash(git *)"
                                        --notify <url>' grants an unattended
                                        allowlist (single-use run token; settings
                                        denies and the firewall still outrank it)
                                        and queues each outcome as an obligation
  engineer-buddy serve [start|stop|status|pause|resume|drain|sweep|targets|install|uninstall]
                                        (v0.68.0) the resident service plane: a
                                        lease-held daemon that flushes the delivery
                                        ledger (persist-before-send, 3 attempts,
                                        dead-target parking, at-most-once claims)
                                        and ticks goals without OS cron; --detach
                                        daemonizes into .buddy/serve/daemon.log;
                                        control is a private socket; enqueue works
                                        with no daemon at all — files are the
                                        interface, the daemon is just the flusher
  engineer-buddy channel [list|add|remove|serve|drain|status]
                                        (alias: channels) push external events
                                        into a live session: webhook → inbox →
                                        next-turn message (.buddy/channels/);
                                        token lives in the ENV, referenced by
                                        name; receiver is LOOPBACK-ONLY with a
                                        per-channel rate limit; one receiver at
                                        a time (serve lock); 'channel drain'
                                        consumes the inbox headless
  engineer-buddy lessons [query...]
                                        (alias: lesson) cross-session lessons:
                                        no query = index stats (entries, torn,
                                        vocabulary); with a query = ranked TOPIC
                                        recall from .buddy/experience — idf-damped,
                                        cue-weighted, threshold 0.35; the same
                                        engine the live session auto-recalls with
                                        (--task "..." | positional words, --max N)
  engineer-buddy telemetry [view|export|reset]
                                        (alias: metrics) opt-in metrics export:
                                        the all-time view over .buddy/events.jsonl
                                        (turns, tokens, tool counts, durations);
                                        'export' lands one DELTA window in
                                        .buddy/telemetry/metrics.jsonl and — when
                                        chat.telemetry.endpoint is set — POSTs a
                                        zero-dep OTLP/HTTP-JSON payload to your
                                        collector (token by env NAME via
                                        headersEnv; --dry-run writes nothing);
                                        auto-flush at turn boundaries rides
                                        chat.telemetry.enabled (default FALSE)
  engineer-buddy notebook [read|insert|replace|delete|move|clear]
                                        (alias: nb) edit a Jupyter notebook
                                        (.ipynb) by cell: 'read' lists the cell
                                        map (indices, types, outputs); the
                                        mutations take -f/--file, 0-based
                                        --index/--after/--to, --type
                                        code|markdown, --source/--source-file/
                                        --stdin, --expect (stale-cell guard),
                                        --clear-outputs, --all. Broken or
                                        oversized notebooks are REFUSED, not
                                        repaired by guesswork; writes are
                                        atomic (tmp+rename)
  engineer-buddy voice [status|record|transcribe|list]
                                        keyless speech-to-text (§11): 'status'
                                        shows the probed recorders + endpoint;
                                        'record' captures a wav via the
                                        machine's own recorder (arecord/rec/
                                        parecord/ffmpeg, bounded); 'transcribe'
                                        POSTs a RIFF WAV to the KEYLESS STT
                                        endpoint (voice.stt.endpoint in
                                        .buddy/settings.json — a local
                                        whisper.cpp or OpenAI-compatible
                                        server; NO credentials field exists,
                                        voice is keyless by contract); 'list'
                                        shows kept dictation audio. Broken or
                                        oversized wavs are REFUSED before any
                                        byte goes on the wire
  engineer-buddy mcp-serve [--allow-writes]   expose Buddy as an MCP stdio server
  engineer-buddy import <session.jsonl>       restore a shared session (then -r <name>)

Environment:
  GITHUB_TOKEN / BUDDY_GITHUB_TOKEN   GitHub token (auto-provided by Actions)
  BUDDY_GATEWAY_ORDER                 override gateway order (csv)
  BUDDY_DISABLE_GATEWAYS              disable gateways (csv)`);
}

function commonOpts(extra = {}) {
  return {
    repo: { type: 'string' },
    config: { type: 'string' },
    debug: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    'repo-dir': { type: 'string' },
    ...extra,
  };
}

function setup(values) {
  setVerbose(Boolean(values.debug));
  const cfg = loadConfig({ file: values.config });
  const router = buildRouter(cfg);
  const github = new GitHubClient({ token: tokenFromEnv(), repo: values.repo, httpMs: cfg.timeouts.httpMs });
  const repo = values['repo-dir'] ? new LocalRepo(values['repo-dir']) : null;
  return { cfg, router, github, repo };
}

/** Wrap a skill run: every failure ends as a graceful comment, exit 0. */
async function graceful(values, { issueNumber = null, prNumber = null, kind = 'task', run }) {
  const { cfg, router, github, repo } = setup(values);
  try {
    const result = await run({ cfg, router, github, repo });
    console.log(JSON.stringify({ status: 'ok', ...(result.outcome ? { outcome: result.outcome } : {}), ...(result.skipped ? { skipped: true, reason: result.reason } : {}) }));
    return 0;
  } catch (e) {
    warn(`${kind} failed: ${e.message}`);
    const target = issueNumber ?? prNumber;
    if (target && !values['dry-run']) {
      try {
        await github.createComment(
          target,
          `## ⚠️ Engineer Buddy could not complete this ${kind}\n\n\`\`\`\n${truncate(e.message, 500)}\n\`\`\`\n\nInspect the local checkout and remote resources before retrying; partial changes may have occurred. *(Recurring? Run the "Buddy Doctor" workflow to check gateway health.)*`
        );
      } catch (e2) {
        warn(`could not post failure notice: ${e2.message}`);
      }
    }
    console.log(JSON.stringify({ status: 'error', error: truncate(e.message, 300) }));
    return 0;
  }
}

async function cmdPrReview(argv) {
  const { values } = parseArgs({ args: argv, options: commonOpts({ pr: { type: 'string' } }), allowPositionals: true });
  if (!values.repo || !values.pr) {
    usage();
    return 2;
  }
  return graceful(values, {
    kind: 'review',
    prNumber: Number.parseInt(values.pr, 10),
    run: ({ cfg, router, github, repo }) =>
      runPrReview({ repoSlug: values.repo, pr: Number.parseInt(values.pr, 10), github, router, repo, config: cfg, dryRun: Boolean(values['dry-run']) }),
  });
}

async function cmdFixIssue(argv) {
  const { values } = parseArgs({ args: argv, options: commonOpts({ issue: { type: 'string' } }), allowPositionals: true });
  if (!values.repo || !values.issue || !values['repo-dir']) {
    usage();
    return 2;
  }
  return graceful(values, {
    kind: 'fix',
    issueNumber: Number.parseInt(values.issue, 10),
    run: ({ cfg, router, github, repo }) =>
      runIssueFix({ repoSlug: values.repo, issue: Number.parseInt(values.issue, 10), github, router, repoDir: repo, config: cfg, dryRun: Boolean(values['dry-run']) }),
  });
}

async function cmdDepAudit(argv) {
  const { values } = parseArgs({ args: argv, options: commonOpts(), allowPositionals: true });
  if (!values.repo || !values['repo-dir']) {
    usage();
    return 2;
  }
  return graceful(values, {
    kind: 'dependency audit',
    run: ({ cfg, router, github, repo }) => runDepAudit({ repoSlug: values.repo, github, router, repoDir: repo, config: cfg, dryRun: Boolean(values['dry-run']) }),
  });
}

async function cmdTriage(argv) {
  const { values } = parseArgs({ args: argv, options: commonOpts({ issue: { type: 'string' } }), allowPositionals: true });
  if (!values.repo || !values.issue) {
    usage();
    return 2;
  }
  return graceful(values, {
    kind: 'triage',
    issueNumber: Number.parseInt(values.issue, 10),
    run: ({ cfg, router, github, repo }) =>
      runIssueTriage({ repoSlug: values.repo, issue: Number.parseInt(values.issue, 10), github, router, repo, config: cfg, dryRun: Boolean(values['dry-run']) }),
  });
}

async function cmdReleaseNotes(argv) {
  const { values } = parseArgs({ args: argv, options: commonOpts({ since: { type: 'string' }, 'post-issue': { type: 'string' } }), allowPositionals: true });
  if (!values.repo) {
    usage();
    return 2;
  }
  return graceful(values, {
    kind: 'release notes',
    issueNumber: values['post-issue'] ? Number.parseInt(values['post-issue'], 10) : null,
    run: ({ cfg, router, github }) =>
      runReleaseNotes({
        repoSlug: values.repo,
        github,
        router,
        since: values.since || null,
        config: cfg,
        dryRun: Boolean(values['dry-run']),
        postToIssue: values['post-issue'] ? Number.parseInt(values['post-issue'], 10) : null,
      }),
  });
}

async function cmdDoctor(argv) {
  const { values } = parseArgs({ args: argv, options: { config: { type: 'string' }, json: { type: 'boolean', default: false }, dir: { type: 'string' }, brain: { type: 'boolean', default: false } } });
  const cfg = loadConfig({ file: values.config });
  const root = path.resolve(values.dir || process.cwd());
  const router = buildRouter(cfg);
  if (values.brain) {
    const brain = router.budgetSnapshot();
    if (values.json) {
      console.log(JSON.stringify({ ok: true, generatedAt: new Date().toISOString(), root, brain }, null, 2));
    } else {
      console.error(renderBrainBudget(brain));
    }
    return 0;
  }
  if (!values.json) console.error(`Engineer Buddy doctor — probing ${router.order.length} keyless gateways…\n`);
  const rows = [];
  for (const name of router.order) {
    const t0 = Date.now();
    try {
      const gw = router.gateways.get(name);
      const out = await gw.chat([{ role: 'user', content: 'Reply with exactly: BUDDY_OK' }], { maxTokens: 20 });
      const ms = Date.now() - t0;
      const ok = out.text.toUpperCase().includes('BUDDY_OK');
      rows.push({ name, ok, ms, model: out.model, note: ok ? 'round-trip OK' : `unexpected reply: ${truncate(out.text, 60)}` });
    } catch (e) {
      rows.push({ name, ok: false, ms: Date.now() - t0, model: '-', note: truncate(e.message, 90) });
    }
  }
  if (!values.json) {
    console.error('\n┌────────────────┬───────┬────────┬──────────────────────────────────────────┐');
    console.error('│ gateway        │ alive │  time  │ model / note                             │');
    console.error('├────────────────┼───────┼────────┼──────────────────────────────────────────┤');
    for (const r of rows) {
      const name = r.name.padEnd(14).slice(0, 14);
      const alive = (r.ok ? '  ✅  ' : '  ❌  ').padEnd(7);
      const ms = `${(r.ms / 1000).toFixed(1)}s`.padStart(6);
      const note = `${r.model} ${r.note}`.replace(/\n/g, ' ').padEnd(40).slice(0, 40);
      console.error(`│ ${name} │${alive}│ ${ms} │ ${note} │`);
    }
    console.error('└────────────────┴───────┴────────┴──────────────────────────────────────────┘');
  }
  const aliveCount = rows.filter((r) => r.ok).length;
  if (!values.json) console.error(`\n${aliveCount}/${rows.length} gateways alive. Chain never fails while ≥1 is up.`);
  // Workspace half of the doctor (v0.66.0): the brain can be perfect and the
  // turn still dies — an untracked file colliding with an incoming commit, a
  // config JSON a hand-edit corrupted, a stash pile nobody remembers. Every
  // check is local and names its fix.
  let checks = [];
  try {
    checks = await runDoctorChecks(root, {
      ollamaEnabled: Boolean(cfg.gateways?.ollama?.enabled),
      ollamaUrl: cfg.gateways?.ollama?.baseUrl,
    });
    if (!values.json) console.error(`\nEngineer Buddy doctor — workspace checks:\n${renderDoctorChecks(checks)}`);
  } catch (e) {
    if (!values.json) console.error(`\n[doctor] workspace checks skipped (${e.message})`);
    checks = [{ name: 'workspace', level: 'fail', detail: `checks skipped: ${e.message}` }];
  }
  if (values.json) {
    let runtime = null;
    try { runtime = await buildRuntimeCapabilities({ root, version: VERSION }); } catch (e) { runtime = { error: e.message }; }
    console.log(JSON.stringify({
      ok: aliveCount > 0,
      generatedAt: new Date().toISOString(),
      root,
      gateways: rows,
      brain: router.budgetSnapshot(),
      workspace: checks,
      runtime,
    }, null, 2));
  }
  return aliveCount > 0 ? 0 : 1;
}

async function cmdAsk(argv) {
  const { values, positionals } = parseArgs({ args: argv, options: { config: { type: 'string' } }, allowPositionals: true });
  const q = positionals.join(' ');
  if (!q) {
    usage();
    return 2;
  }
  const cfg = loadConfig({ file: values.config });
  const router = buildRouter(cfg);
  const out = await router.chat([{ role: 'user', content: q }], { maxTokens: 1024 });
  console.log(out.text);
  console.error(`\n— ${out.gateway}/${out.model} in ${(out.latencyMs / 1000).toFixed(1)}s`);
  return 0;
}

// ── Buddy Code (local interactive / one-shot) ────────────────────────────────

async function cmdChat(argv, { oneShot = false } = {}) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      p: { type: 'string' },
      safe: { type: 'boolean', default: false },
      yolo: { type: 'boolean', default: false },
      'add-dir': { type: 'string', multiple: true },
      'strict-tools': { type: 'boolean', default: false },
      'grant-tool': { type: 'string', multiple: true },
      record: { type: 'string' },
      quiet: { type: 'boolean', default: false },
      config: { type: 'string' },
      dir: { type: 'string' },
      worktree: { type: 'boolean', default: false },
      replay: { type: 'boolean', default: false },
      retrace: { type: 'boolean', default: false },
      from: { type: 'string' },
      until: { type: 'string' },
      swap: { type: 'string' },
      set: { type: 'string' },
      apply: { type: 'boolean', default: false },
      c: { type: 'boolean', default: false },
      continue: { type: 'boolean', default: false },
      r: { type: 'string' },
      resume: { type: 'string' },
      o: { type: 'string' },
      'output-format': { type: 'string' },
      version: { type: 'boolean', default: false },
    },
    allowPositionals: true,
  });
  // --version LATE in a chat vector (e.g. `buddy -p "x" --version`) prints and exits
  // BEFORE loadConfig/buildRouter — a version probe needs neither config nor network,
  // and the strict parser must never see the option as an unknown-flag crash.
  if (values.version) { console.log(VERSION); return 0; }
  if (values['grant-tool']?.length && !values['strict-tools']) throw new Error('--grant-tool requires --strict-tools');
  if (values['strict-tools'] && !(oneShot || values.p || !process.stdin.isTTY)) throw new Error('--strict-tools is supported only in one-shot mode');

  // --add-dir (v0.65): repeatable; each occurrence mounts one external directory
  // for this session. Absolute or workspace-relative — resolved against the root.
  const addDirs = (values['add-dir'] || []).map((d) => path.resolve(d));
  const cfg = loadConfig({ file: values.config });
  const router = buildRouter(cfg);
  let root = values.dir ? path.resolve(values.dir) : process.cwd();

  // --replay (v0.37.0): watch a saved session step-by-step. Read-only — the
  // JSONL is never touched — so it runs BEFORE worktree isolation (a replay
  // wants the sessions of the directory you are IN, not a fresh checkout).
  if (values.replay) {
    const needle = positionals[0] || null;
    const file = needle ? findSession(root, needle) : latestSession(root);
    if (!file) {
      console.error(`buddy: nothing to replay — ${needle ? `no session matches "${needle}"` : 'no saved sessions'} in ${root}`);
      return 2;
    }
    const { playReplay } = await import('./terminal/replay.js');
    const out = await playReplay({ file });
    if (!out.ok) console.error(`buddy: replay failed — ${out.error}`);
    return out.ok ? 0 : 2;
  }

  // --retrace (v0.40.0): time-travel debugging — rebuild a saved session's
  // file timeline deterministically, optionally swapping ONE step's args.
  // Dry run by default; --apply writes the what-if state (checkpoints first).
  if (values.retrace) {
    const needle = positionals[0] || null;
    const file = needle ? findSession(root, needle) : latestSession(root);
    if (!file) {
      console.error(`buddy: nothing to retrace — ${needle ? `no session matches "${needle}"` : 'no saved sessions'} in ${root}`);
      return 2;
    }
    const { runRetrace } = await import('./tools/timetravel.js');
    let set = null;
    if (values.set) {
      try { set = JSON.parse(values.set); } catch {
        console.error('buddy: --set must be a JSON object, e.g. --set \'{"find":"draft","replace":"what-if"}\'');
        return 2;
      }
    }
    const out = runRetrace({
      root,
      file,
      from: Number(values.from) || 1,
      until: values.until ? Number(values.until) : null,
      swap: values.swap != null ? Number(values.swap) : null,
      set,
      apply: Boolean(values.apply),
    });
    console.log(out.report);
    return out.ok ? 0 : 2;
  }

  // --worktree (v0.36.0): isolate this run in its own git worktree — a fresh
  // checkout of HEAD on a buddy/<slug> branch under .buddy/worktrees/. The
  // user's dirty tree stays theirs; the run's edits, stages, and commits land
  // in the worktree, and the diff between the two is plain git. The tree
  // OUTLIVES the run on purpose (it may hold unmerged work) — the exit note
  // prints the exact removal command.
  let worktreeNote = null;
  if (values.worktree) {
    const wt = createWorktree(root, { slug: worktreeSlug(new Date()) });
    if (wt.ok) {
      console.error(`[buddy] --worktree: isolated in ${wt.path}`);
      console.error(`[buddy]           branch ${wt.branch} (fresh checkout of HEAD — your dirty tree is untouched)`);
      worktreeNote = wt;
      root = wt.path;
    } else {
      console.error(`[buddy] --worktree failed, continuing in ${root}: ${wt.error}`);
    }
  }

  // Session continuity: -c continues the newest session here; -r <name>
  // resumes a named one (exact name → suffix → substring).
  const resumeNeedle = values.r ?? values.resume;
  let resumeFile = null;
  if (resumeNeedle) {
    resumeFile = findSession(root, resumeNeedle);
    if (!resumeFile) {
      console.error(`buddy: no session matches "${resumeNeedle}" in ${root} — /sessions lists what exists`);
      return 2;
    }
  } else if (values.c || values.continue) {
    resumeFile = latestSession(root);
    if (!resumeFile) {
      console.error(`buddy: nothing to continue — no sessions in ${root}`);
      return 2;
    }
    console.error(`[buddy] continuing: ${path.basename(resumeFile)}`);
  }

  const fmt = (values.o || values['output-format'] || 'text').toLowerCase();
  if (!['text', 'json', 'stream-json'].includes(fmt)) {
    console.error(`buddy: --output-format must be text | json | stream-json (got "${fmt}")`);
    return 2;
  }

  if (oneShot || values.p || !process.stdin.isTTY) {
    let task = values.p || positionals.join(' ');
    // stdin pipe support: echo "task" | buddy -p  ·  cat task.md | buddy -p
    if (!task && !process.stdin.isTTY) {
      try {
        task = fs.readFileSync(0, 'utf8').trim();
      } catch {
        task = '';
      }
    }
    if (!task) {
      usage();
      return 2;
    }
    const out = await runOneShot({
      router,
      root,
      task,
      safe: Boolean(values.safe),
      yolo: Boolean(values.yolo),
      quiet: Boolean(values.quiet),
      config: cfg,
      outputFormat: fmt,
      resumeFrom: resumeFile,
      extraDirs: addDirs,
      directToolGrants: values['strict-tools'] ? (values['grant-tool'] || []) : null,
    });
    // v0.36.0 review catch: the kept-note used to print only on the
    // interactive path (via the onExit hook) — a --worktree one-shot run
    // returned without ever naming the kept tree or its removal command.
    if (worktreeNote) printWorktreeNote(worktreeNote);
    if (!out.said) {
      if (fmt !== 'json' && fmt !== 'stream-json') console.error('buddy: no final reply (see events above)');
      return 1;
    }
    return 0;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('buddy: interactive mode needs a real terminal (TTY).');
    console.error('       run `buddy` in your terminal, or use one-shot mode: buddy -p "task"');
    return 2;
  }
  // v0.36.0 drill catch: the REPL owns the process — every interactive exit
  // funnels through its close handler's process.exit(0), so code AFTER
  // startRepl is dead. The worktree kept-note rides the onExit hook instead
  // (called by the close handler before the exit, still inside the terminal).
  const exitNote = worktreeNote ? () => printWorktreeNote(worktreeNote) : null;
  const exitCode = (await startRepl({ router, root, config: cfg, yolo: Boolean(values.yolo), resumeFrom: resumeFile, record: values.record || null, onExit: exitNote, extraDirs: addDirs })) ?? 0;
  return exitCode;
}

/** The --worktree kept-note: where the tree lives and exactly how to remove it. */
function printWorktreeNote(wt) {
  console.error(`\n[buddy] worktree kept: ${wt.path} (branch ${wt.branch})`);
  console.error(`[buddy]   review: git -C "${wt.path}" diff HEAD   ·   remove: git worktree remove "${wt.path}"`);
}

async function cmdInit(argv) {
  const { values } = parseArgs({ args: argv, options: { dir: { type: 'string' } }, allowPositionals: true });
  const root = values.dir ? path.resolve(values.dir) : process.cwd();
  const created = ensureHarness(root);
  if (created.length) {
    console.error(`Harness scaffolded in ${root}:`);
    for (const f of created) console.error(`  + ${f}`);
    console.error('\nEdit these markdown files to shape how Buddy works in this repo.');
  } else {
    console.error('Harness already present — nothing to do.');
  }
  return 0;
}

async function cmdImport(argv) {
  const { values, positionals } = parseArgs({ args: argv, options: { dir: { type: 'string' } }, allowPositionals: true });
  const src = positionals[0];
  if (!src) {
    console.error('usage: buddy import <session.jsonl> — restores a shared session into .buddy/sessions/ (then buddy -r <name>)');
    return 2;
  }
  const root = values.dir ? path.resolve(values.dir) : process.cwd();
  try {
    const r = importSession(root, src);
    console.error(`imported ${r.events} events → ${r.target}${r.renamed ? ' (name conflict — stamped copy)' : ''}`);
    console.error(`resume it:  buddy -r ${path.basename(r.target, '.jsonl')}`);
    return 0;
  } catch (e) {
    console.error(`buddy: import failed — ${e.message}`);
    return 2;
  }
}

async function cmdMcpServe(argv) {
  const { values } = parseArgs({
    args: argv,
    options: { dir: { type: 'string' }, 'allow-writes': { type: 'boolean', default: false } },
    allowPositionals: true,
  });
  const root = values.dir ? path.resolve(values.dir) : process.cwd();
  startMcpServer(root, { writes: Boolean(values['allow-writes']), version: VERSION });
  console.error(`[buddy] MCP stdio server up — root ${root}, writes ${values['allow-writes'] ? 'ENABLED' : 'disabled (--allow-writes to enable)'}`);
  // The stdio loop owns the process until stdin closes (the parent agent's
  // transport closes the pipe when it shuts us down).
  return new Promise((resolve) => {
    const done = () => resolve(0);
    if (process.stdin.isTTY) {
      // No parent transport (someone ran it by hand) — idle forever is a
      // mistake; wait 3s then bail with a hint.
      setTimeout(() => {
        console.error('[buddy] no MCP transport on stdin (TTY) — run me from an MCP client, e.g. .buddy/mcp.json: {"command":"buddy","args":["mcp-serve"]}');
        resolve(2);
      }, 3000);
      return;
    }
    process.stdin.once('end', done);
    process.stdin.once('close', done);
  });
}/** `buddy benchmark` — THE CONTRACT, demonstrated on demand (v0.45.0). */
async function cmdBenchmark(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      dir: { type: 'string' },
      dim: { type: 'string' },
      fast: { type: 'boolean', default: false },
      list: { type: 'boolean', default: false },
      resume: { type: 'boolean', default: false },
      rerun: { type: 'boolean', default: false },
      from: { type: 'string' },
      config: { type: 'string' },
    },
    allowPositionals: false,
  });
  const { DIMENSIONS, parseDimList, runBenchmark, scorecardText } = await import('./benchmark.js');
  if (values.list) {
    console.error('buddy benchmark — THE CONTRACT (seven dimensions):\n');
    for (const d of DIMENSIONS) {
      console.error(`  ${d.title.padEnd(14)} ${d.kind.padEnd(10)} ${d.rubric}`);
    }
    console.error('\nusage: buddy benchmark [--dim research,reason,...] [--fast] [--resume [--from DIR] [--rerun]] — live dimensions need a reachable keyless brain; they SKIP honestly otherwise. --resume reuses PASS rows from the latest scorecard and reruns only SKIP/FAIL rows.');
    return 0;
  }
  const sel = parseDimList(values.dim);
  if (sel.error) {
    console.error(`buddy: ${sel.error}`);
    return 2;
  }
  const root = values.dir ? path.resolve(values.dir) : process.cwd();
  let out;
  try {
    out = await runBenchmark({ root, dims: sel.dims, fast: Boolean(values.fast), resume: Boolean(values.resume), resumeFrom: values.from || null, rerun: Boolean(values.rerun), config: values.config || null });
  } catch (e) {
    console.error(`buddy: benchmark failed honestly — ${e?.message || e}`);
    return 2;
  }
  console.error('\n' + scorecardText(out.results, { passed: out.passed, failed: out.failed, skipped: out.skipped, score: out.score, benchDir: out.benchDir, fast: Boolean(values.fast), brain: out.brain }));
  if (out.failed > 0) return 2;
  if (out.passed === 0) return 1; // nothing scored (all skipped) — honest, but not a pass
  return 0;
}

/** `buddy telemetry` (v0.53.0) — opt-in metrics export (§11): the all-time
 *  view, one cursor-based DELTA export (JSONL sink + optional OTLP/HTTP JSON
 *  collector wire), and the explicit cursor reset. The engine is telemetry.js. */
async function cmdTelemetry(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      dir: { type: 'string' },
      'dry-run': { type: 'boolean' },
      yes: { type: 'boolean' },
    },
    allowPositionals: true,
  });
  const T = await import('./telemetry.js');
  const root = values.dir ? path.resolve(values.dir) : process.cwd();
  const sub = String(positionals[0] ?? 'view').toLowerCase();
  try {
    if (sub === 'view' || sub === 'status') {
      console.error('\n' + T.telemetryViewText(root) + '\n');
      return 0;
    }
    if (sub === 'export') {
      // the engine never touches process.env (testable + the secret stays
      // out of the engine) — the CLI resolves headersEnv here, the ONE place
      const { config: tcfg, problems: tcfgProblems } = T.readTelemetryConfig(root);
      // BROKEN CONFIG IS A REFUSAL, not a degradation (the goals/channels
      // precedent: junk is HELD honestly — an export with a refused knob
      // must not silently run as JSONL-only while the operator believes the
      // wire is configured)
      if (tcfgProblems.length) {
        console.error('buddy: telemetry export refused — the chat.telemetry config has problems:');
        for (const p of tcfgProblems) console.error(`  - ${p}`);
        console.error('fix .buddy/settings.json (or ~/.buddy/settings.json) and re-run; nothing was exported.');
        return 2;
      }
      const token = tcfg?.headersEnv ? process.env[tcfg.headersEnv] : undefined;
      const r = await T.exportTelemetry(root, { dryRun: Boolean(values['dry-run']), token });
      if (r.dryRun) {
        console.error(`dry run — nothing was written (no sink line, no cursor move, no POST):`);
        console.error(`  would export : ${r.events.read} event(s) (${r.events.torn} torn counted, ${r.events.giants} giant discarded) since byte ${r.cursor.before}`);
        console.error(`  would count  : turns ${r.metrics.turns} · calls ${r.metrics.calls} · ~${r.metrics.tokIn} tok in · ~${r.metrics.tokOut} out · tools ${Object.keys(r.metrics.byTool).length} distinct · denied ${r.metrics.denied}`);
        console.error(`  would sink   : ${r.sink === null ? '.buddy/telemetry/metrics.jsonl (one DELTA record)' : r.sink}`);
        console.error(`  would post   : ${r.otlp.wouldPost ? r.problems.length ? 'endpoint configured — see problems' : 'endpoint configured' : 'nothing (no endpoint configured — JSONL sink only)'}`);
        for (const p of r.problems) console.error(`  problem: ${p}`);
        return 0;
      }
      if (!r.ok) {
        console.error(`buddy: telemetry export failed honestly — ${(r.problems[r.problems.length - 1] || 'unknown reason')}`);
        return 2;
      }
      if (r.note) { console.error(r.note); return 0; }
      console.error(`exported one DELTA window (${r.window.bytes} bytes): turns ${r.metrics.turns} · calls ${r.metrics.calls} · ~${r.metrics.tokIn} in / ~${r.metrics.tokOut} out · tools ${Object.keys(r.metrics.byTool).length} distinct (denied ${r.metrics.denied})`);
      console.error(`  sink  : ${r.sink}`);
      console.error(`  cursor: ${r.cursor.before} → ${r.cursor.after}${r.reset ? ' (reset — the events log shrank below the old cursor)' : ''}`);
      if (r.events.torn) console.error(`  torn  : ${r.events.torn} corpse line(s) counted, never guessed`);
      if (r.otlp.attempted) console.error(`  otlp  : ${r.otlp.sent ? `sent — collector answered ${r.otlp.status}` : `NOT sent — ${r.otlp.reason}`}`);
      else if (r.otlp.reason) console.error(`  otlp  : not attempted — ${r.otlp.reason}`);
      for (const p of r.problems) console.error(`  problem: ${p}`);
      return 0;
    }
    if (sub === 'reset') {
      if (!values.yes) {
        console.error('refusing to reset the export cursor without --yes — a reset SKIPS the log history (the events log itself is never touched).');
        console.error('usage: buddy telemetry reset --yes   (cursor → end of log; future exports start from now)');
        return 2;
      }
      const target = T.resetCursorToEnd(root);
      console.error(`cursor reset to ${target} — the next export starts from now (history is skipped, not deleted)`);
      return 0;
    }
    console.error(`buddy: unknown telemetry subcommand "${sub}" — known: view | export | reset`);
    return 2;
  } catch (e) {
    console.error(`buddy: telemetry failed honestly — ${e?.message || e}`);
    return 2;
  }
}

/** `buddy notebook` (v0.54.0) — Jupyter notebook (.ipynb) cell editing (§11):
 *  read the cell map, then insert/replace/delete/move/clear_outputs. The
 *  engine is notebook.js; indices are 0-based and canonical-or-refused;
 *  broken notebooks are refused, never repaired by guesswork; writes are
 *  atomic (tmp+rename). Refusals exit 2 with the reason on stderr. */
async function cmdNotebook(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      file: { type: 'string', short: 'f' },
      index: { type: 'string' },
      after: { type: 'string' },
      to: { type: 'string' },
      type: { type: 'string' },
      source: { type: 'string' },
      'source-file': { type: 'string' },
      stdin: { type: 'boolean' },
      expect: { type: 'string' },
      'clear-outputs': { type: 'boolean' },
      all: { type: 'boolean' },
      dir: { type: 'string' },
    },
    allowPositionals: true,
  });
  const NB = await import('./notebook.js');
  const sub = String(positionals[0] ?? '').toLowerCase();
  try {
    if (!['read', 'insert', 'replace', 'delete', 'move', 'clear'].includes(sub)) {
      console.error(`buddy: unknown notebook subcommand "${sub || '(none)'}" — known: read | insert | replace | delete | move | clear`);
      console.error('  every subcommand takes -f/--file <path.ipynb>; indices are 0-based.');
      return 2;
    }
    const rel = values.file;
    if (!rel || String(rel).includes('..')) {
      console.error('buddy: notebook needs -f/--file <path.ipynb> (no ".." segments)');
      return 2;
    }
    if (!NB.isNotebookPath(rel)) {
      console.error(`buddy: "${rel}" is not a .ipynb — this command edits notebook cells only`);
      return 2;
    }
    const abs = path.resolve(values.dir ? path.resolve(values.dir) : process.cwd(), rel);
    if (sub === 'read') {
      console.error('\n' + NB.notebookReadText(abs) + '\n');
      return 0;
    }
    const op = sub === 'clear' ? 'clear_outputs' : sub;
    const args = {};
    if (values.index != null) args.index = values.index;
    if (values.after != null) args.after = values.after;
    if (values.to != null) args.to = values.to;
    if (values.type != null) args.cellType = values.type;
    if (values.expect != null) args.expect = values.expect;
    if (values['clear-outputs']) args.clearOutputs = true;
    if (values.all) args.all = true;
    if (sub === 'insert' || sub === 'replace') {
      if (values.source != null) args.source = values.source;
      else if (values['source-file']) args.source = fs.readFileSync(path.resolve(values['source-file']), 'utf8');
      else if (values.stdin) args.source = fs.readFileSync(0, 'utf8');
      if (typeof args.source !== 'string' || args.source === '') {
        console.error('buddy: insert/replace needs --source "text", --source-file <path>, or --stdin');
        return 2;
      }
    }
    const r = NB.nbEdit(abs, op, args);
    const bits = [`OK ${r.op}`, r.index != null ? `cell [${r.index}]` : '', r.to != null ? `→ [${r.to}]` : '', r.cellType || '', `${r.cellsBefore}→${r.cellsAfter} cells`, `${r.bytesBefore}→${r.bytesAfter} bytes`].filter(Boolean);
    console.error(bits.join(' '));
    if (r.outputs) console.error(`  outputs: ${r.outputs}`);
    if (r.moved === false) console.error('  (to === index — nothing moved, nothing written)');
    for (const w of r.warnings || []) console.error(`  warning: ${w}`);
    return 0;
  } catch (e) {
    console.error(`buddy: notebook ${sub} refused — ${e?.message || e}`);
    return 2;
  }
}

/** `buddy voice` (v0.55.0) — keyless speech-to-text (§11): status / record /
 *  transcribe / list. The engine is voice.js. Broken or oversized wavs are
 *  refused with the parser's own position BEFORE any byte goes on the wire;
 *  the endpoint contract is keyless (no credentials field exists to set);
 *  refusals exit 2 with the reason on stderr. */
async function cmdVoice(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      file: { type: 'string', short: 'f' },
      out: { type: 'string' },
      secs: { type: 'string' },
      dir: { type: 'string' },
    },
    allowPositionals: true,
  });
  const V = await import('./voice.js');
  const { loadSettingsView } = await import('./settings.js');
  const root = values.dir ? path.resolve(values.dir) : process.cwd();
  const sub = String(positionals[0] ?? 'status').toLowerCase();
  try {
    if (!['status', 'record', 'transcribe', 'list'].includes(sub)) {
      console.error(`buddy: unknown voice subcommand "${sub || '(none)'}" — known: status | record | transcribe | list`);
      return 2;
    }
    const { cfg, problems } = V.readVoiceConfig(loadSettingsView(root));
    if (sub === 'status') {
      console.error('\n' + V.voiceStatusText(root, { settingsView: loadSettingsView(root) }) + '\n');
      return 0;
    }
    if (problems.length) {
      console.error(`buddy: voice config has problems — fix .buddy/settings.json before using voice:`);
      for (const p of problems) console.error(`  - ${p}`);
      return 2;
    }
    if (sub === 'list') {
      const dir = V.voiceDirPath(root);
      let entries = [];
      try { entries = fs.readdirSync(dir).filter((f) => f.endsWith('.wav')); } catch { /* absent — normal */ }
      if (!entries.length) {
        console.error(`\nno kept audio in ${dir} — dictation wavs are deleted after transcription unless voice.record.keepAudio is true\n`);
        return 0;
      }
      console.error(`\nkept audio (${dir}):`);
      for (const f of entries) {
        const st = fs.statSync(path.join(dir, f));
        console.error(`  ${f}  ${st.size} bytes  ${st.mtime.toISOString()}`);
      }
      console.error('');
      return 0;
    }
    if (sub === 'record') {
      const dir = V.voiceDirPath(root);
      fs.mkdirSync(dir, { recursive: true });
      const name = values.out && !String(values.out).includes('..')
        ? (String(values.out).endsWith('.wav') ? String(values.out) : `${String(values.out)}.wav`)
        : `dictation-${Date.now()}.wav`;
      const abs = path.isAbsolute(name) ? name : path.join(dir, name);
      const secs = values.secs ?? cfg.maxSeconds;
      const r = await V.recordAudio({ outPath: abs, seconds: secs, eventsRoot: root });
      console.error(`OK record · ${r.recorder} · ${r.audio.sampleRate}Hz ${r.audio.channels}ch · ${r.audio.durationSec}s · ${r.bytes} bytes · ${r.ms}ms`);
      console.error(`  saved: ${abs}`);
      console.error(`  next : buddy voice transcribe -f ${abs}`);
      return 0;
    }
    // transcribe
    const rel = values.file;
    if (!rel || String(rel).trim() === '') {
      console.error('buddy: transcribe needs -f/--file <path.wav>');
      return 2;
    }
    const abs = path.isAbsolute(rel) ? rel : path.resolve(values.dir ? path.resolve(values.dir) : process.cwd(), rel);
    const r = await V.transcribeWav({ abs, cfg, eventsRoot: root });
    console.error(V.transcribeReceiptText(r));
    return 0;
  } catch (e) {
    console.error(`buddy: voice ${sub} refused — ${e?.message || e}`);
    return 2;
  }
}

/** `buddy lessons` (v0.52.0) — cross-session lessons: index stats, or ranked
 *  topic recall for a query. The same recall engine the live session rides. */
async function cmdLessons(argv) {
  let values, positionals;
  try {
    ({ values, positionals } = parseArgs({
      args: argv,
      options: {
        dir: { type: 'string' },
        task: { type: 'string' },
        max: { type: 'string' },
      },
      allowPositionals: true,
    }));
  } catch {
    // RED TEAM v0.52 fix: a dash-leading literal query (`buddy lessons -999`)
    // is a QUERY, not an option cluster — parseArgs refused it with a generic
    // exit 2. Scan the three known flags by hand; everything else is query.
    values = {};
    positionals = [];
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if ((a === '--dir' || a === '--task' || a === '--max') && i + 1 < argv.length) {
        values[a.slice(2)] = argv[++i];
        continue;
      }
      positionals.push(a);
    }
  }
  const L = await import('./lessons.js');
  const root = values.dir ? path.resolve(values.dir) : process.cwd();
  const query = values.task ?? (positionals.length ? positionals.join(' ') : null);
  // canonical-only knob (the v0.50/v0.51 lesson): pure digits or default —
  // '5\n' or 'abc' never becomes 5-by-coincidence.
  const max = /^\d+$/.test(String(values.max ?? '')) ? Math.max(1, Math.min(20, parseInt(values.max, 10))) : 5;
  if (query) console.log('\n' + L.lessonsRecallText(root, query, { max }) + '\n');
  else console.log('\n' + L.lessonsIndexText(root) + '\n');
  return 0;
}

async function cmdChannel(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      dir: { type: 'string' },
      'token-env': { type: 'string' },
      path: { type: 'string' },
      'max-per-minute': { type: 'string' },
      'max-bytes': { type: 'string' },
      port: { type: 'string' },
      limit: { type: 'string' },
      host: { type: 'string' },
    },
    allowPositionals: true,
  });
  const C = await import('./channels.js');
  const line = (s, n = 60) => C.oneLine(s, n);
  const root = values.dir ? path.resolve(values.dir) : process.cwd();
  const sub = String(positionals[0] ?? 'list').toLowerCase();
  try {
    if (sub === 'list' || sub === 'ls') {
      const l = C.loadChannels(root);
      console.error('\n' + C.channelsTableText(l.channels, l.problems) + '\n');
      return 0;
    }
    if (sub === 'add') {
      const name = positionals[1];
      if (!name) { console.error('usage: buddy channel add <name> --token-env NAME [--path /hook/x] [--max-per-minute N] [--max-bytes N]'); return 2; }
      const { channel } = C.addChannel(root, {
        name,
        tokenEnv: values['token-env'],
        hookPath: values.path,
        maxPerMinute: values['max-per-minute'],
        maxBytes: values['max-bytes'],
      });
      console.error(`channel added: ${channel.name} — POST ${channel.path}`);
      console.error(`  token: $${channel.tokenEnv} (the VALUE lives in the environment, never in config) · rate ${channel.maxPerMinute}/min · ≤${channel.maxBytes}B`);
      console.error('  receive: buddy channel serve --port 7788   drain: buddy channel drain');
      return 0;
    }
    if (sub === 'remove' || sub === 'rm') {
      const { channel } = C.removeChannel(root, positionals[1]);
      console.error(`channel removed: ${channel.name} — POST ${channel.path} is no longer served`);
      return 0;
    }
    if (sub === 'status') {
      console.error('\n' + C.statusText(root) + '\n');
      return 0;
    }
    if (sub === 'drain') {
      const out = C.drainInbox(root, { limit: values.limit });
      if (out.reset) console.error('! the inbox shrank below the cursor (rotated or truncated) — the drain reset to zero and says so');
      if (out.torn) console.error(`! ${out.torn} torn trailing line skipped (a receiver died mid-write) — it cannot block the cursor`);
      if (!out.events.length) {
        console.error(out.skipped ? `0 new events (${out.skipped} junk line(s) skipped honestly)` : '0 new events — the inbox is drained');
        return 0;
      }
      for (const e of out.events) {
        console.error(`${String(e.at ?? '').replace('T', ' ').slice(0, 19)}  ${line(e.channel, 16).padEnd(17)} ${e.id ?? '(no id)'}`);
        console.error(`  ${line(e.text, 200)}`);
        const mk = Object.keys(e.meta ?? {});
        if (mk.length) console.error(`  meta: ${mk.map((k) => `${k}=${line(e.meta[k], 40)}`).join(' ')}`);
      }
      if (out.skipped) console.error(`(${out.skipped} junk line(s) skipped honestly)`);
      console.error(`cursor advanced — ${out.events.length} event(s) consumed`);
      return 0;
    }
    if (sub === 'serve') {
      const host = C.assertLoopbackHost(values.host ?? '127.0.0.1');
      const port = Number(values.port ?? 7788);
      if (!Number.isInteger(port) || port < 0 || port > 65535) { console.error(`invalid --port "${line(values.port, 20)}" — expected 0..65535`); return 2; }
      const lock = C.acquireServeLock(root);
      if (lock.busy) {
        console.error(`! a receiver already holds ${C.lockPath(root)} (pid ${lock.info?.pid ?? '?'}, since ${lock.info?.at ?? '?'}) — one receiver at a time; a second writer on the inbox is a corruption vector, not a feature`);
        return 3;
      }
      if (lock.stole) console.error(`! stale receiver lock stolen (holder since ${lock.staleHolder?.at ?? '?'}, pid ${lock.staleHolder?.pid ?? '?'}) — a dead receiver cannot own the inbox forever`);
      const { channels } = C.loadChannels(root);
      const unset = channels.filter((c) => !process.env[c.tokenEnv]);
      for (const c of unset) console.error(`! $${c.tokenEnv} is not set — channel "${c.name}" will refuse every request with an honest 503 until the env var exists`);
      const server = C.createChannelServer({ root, host, port, env: process.env, log: (row) => console.error(`  ${row.at.slice(11, 19)} ${row.method} ${row.path} → ${row.status}`) });
      await new Promise((res, rej) => { server.once('listening', res); server.once('error', rej); });
      const addr = server.address();
      console.error(`channel receiver UP on http://${addr.address}:${addr.port} (loopback only) — ${channels.length} channel(s)`);
      console.error('  webhook POSTs land in .buddy/channels/inbox.jsonl; the live session picks them up at the next idle — buddy channel drain consumes them headless');
      console.error('  Ctrl+C stops the receiver (the lock is released, the inbox stays)');
      let stopping = false;
      process.on('SIGINT', () => {
        if (stopping) return;
        stopping = true;
        console.error('\nreceiver stopping — lock released');
        try { C.releaseServeLock(root); } catch { /* best effort on the way out */ }
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 500).unref();
      });
      process.on('exit', () => { try { C.releaseServeLock(root); } catch { /* best effort */ } });
      return new Promise(() => {}); // the receiver owns the process until SIGINT
    }
    console.error(`buddy: unknown channel subcommand "${line(sub, 24)}" — known: list | add | remove | serve | drain | status`);
    return 2;
  } catch (e) {
    console.error(`buddy: channel failed honestly — ${e?.message || e}`);
    return 2;
  }
}

// ── buddy serve (v0.68.0, the serve rebuild — docs/serve-rebuild-plan.md) ───

/** Write the supervisor unit for the serve daemon. Exit-code semantics are
 *  the point: 0 clean, 75 transient (Restart=on-failure retries it), 78
 *  fatal (the restart guard tripped — a supervisor must NOT loop on 78). */
function serveInstallUnit(root, { entry }) {
  const node = process.execPath;
  if (process.platform === 'linux') {
    const dir = path.join(os.homedir(), '.config', 'systemd', 'user');
    const file = path.join(dir, 'buddy-serve.service');
    const body = [
      '[Unit]',
      'Description=Engineer Buddy serve (delivery ledger + goals ticker)',
      'After=network-online.target',
      '',
      '[Service]',
      `ExecStart=${node} ${entry} serve start --dir ${root}`,
      'Restart=on-failure',
      'RestartSec=15s',
      '# 75 = transient (lease lost) — retried after RestartSec.',
      '# 78 = the restart guard tripped — stays down until an operator acts.',
      '',
      '[Install]',
      'WantedBy=default.target',
      '',
    ].join('\n');
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, body);
      return { ok: true, text: `systemd user unit written: ${file}\n  enable: systemctl --user daemon-reload && systemctl --user enable --now buddy-serve.service\n  logs  : journalctl --user -u buddy-serve.service -f   ·   buddy serve status` };
    } catch (e) {
      return { ok: false, text: `could not write the unit (${e.message}) — run buddy serve start --detach under your own supervisor` };
    }
  }
  if (process.platform === 'darwin') {
    const dir = path.join(os.homedir(), 'Library', 'LaunchAgents');
    const file = path.join(dir, 'com.engineer-buddy.serve.plist');
    const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.engineer-buddy.serve</string>
  <key>ProgramArguments</key><array>
    <string>${esc(node)}</string><string>${esc(entry)}</string>
    <string>serve</string><string>start</string><string>--dir</string><string>${esc(root)}</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>15</integer>
</dict></plist>
`;
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, body);
      return { ok: true, text: `launchd agent written: ${file}\n  load: launchctl load ${file}\n  logs : buddy serve status (stdout also lands in .buddy/serve/daemon.log)` };
    } catch (e) {
      return { ok: false, text: `could not write the agent (${e.message}) — run buddy serve start --detach under your own supervisor` };
    }
  }
  return { ok: false, text: `no service installer for ${process.platform} — run \`buddy serve start --detach\` from your own supervisor (the exit codes are already supervisor-shaped: 0 clean · 75 transient · 78 fatal)` };
}

async function cmdServe(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      dir: { type: 'string' },
      detach: { type: 'boolean', default: false },
      tick: { type: 'string' },
      'no-goals': { type: 'boolean', default: false },
      forget: { type: 'string' },
    },
    allowPositionals: true,
  });
  const root = values.dir ? path.resolve(values.dir) : process.cwd();
  const sub = String(positionals[0] ?? 'status').toLowerCase();
  const S = await import('./serve/daemon.js');
  const C = await import('./serve/control.js');
  const D = await import('./serve/delivery.js');
  const L = await import('./serve/lease.js');
  const P = await import('./serve/paths.js');
  try {
    if (sub === 'start') {
      if (values.detach) {
        // daemonize the zero-dep way: a detached child of THIS binary, output
        // into the serve plane's own log, no shell, no pid files of ours.
        fs.mkdirSync(P.servePath(root), { recursive: true });
        const out = fs.openSync(P.daemonLogPath(root), 'a');
        const entry = path.resolve(process.argv[1] || 'src/index.js');
        const child = spawn(process.execPath, [entry, 'serve', 'start', '--dir', root], { detached: true, stdio: ['ignore', out, out] });
        child.unref();
        for (let i = 0; i < 12; i++) {
          await new Promise((r) => setTimeout(r, 500));
          const st = await C.controlRequest(root, 'status', { timeoutMs: 1000 });
          if (st.ok) {
            console.error(`[serve] daemon up — boot ${st.status.bootId}, pid ${st.status.pid} (log: ${P.daemonLogPath(root)})`);
            return 0;
          }
        }
        console.error(`[serve] the daemon did not answer within 6s — the log says why: ${P.daemonLogPath(root)}`);
        return 1;
      }
      return await S.startDaemon(root, {
        tickMs: (Number(values.tick) || 0) * 1000 || undefined,
        goalsTicker: !values['no-goals'],
      });
    }
    if (sub === 'stop') {
      const r = await C.controlRequest(root, 'stop');
      if (r.ok) { console.error('[serve] stop accepted — the daemon finishes its tick, releases the lease, exits 0'); return 0; }
      console.error(`[serve] ${r.error}`);
      return r.unreachable ? 1 : 2;
    }
    if (sub === 'pause' || sub === 'resume') {
      const r = await C.controlRequest(root, sub);
      if (r.ok) {
        console.error(`[serve] ${sub}d — delivery and the goals ticker ${sub === 'pause' ? 'hold (the marker survives a restart)' : 'resume'}`);
        return 0;
      }
      console.error(`[serve] ${r.error}`);
      return 1;
    }
    if (sub === 'drain') {
      const r = await C.controlRequest(root, 'drain');
      if (r.ok) { console.error('[serve] drain requested — the current tick finishes, the lease releases, exit 0'); return 0; }
      console.error(`[serve] ${r.error}`);
      return 1;
    }
    if (sub === 'sweep') {
      const r = D.sweepDelivery(root, { bootId: 'offline-sweep' });
      console.error(`sweep: ${r.settledUnknown} claimed send(s) settled 'unknown' (at-most-once) · ledger ${r.compacted ? 'compacted' : 'left as-is'} · hygiene: ${r.torn} torn, ${r.giants} giant line(s)`);
      return 0;
    }
    if (sub === 'targets') {
      if (values.forget) {
        const r = D.forgetDeadTarget(root, values.forget);
        if (!r.ok) { console.error(`[serve] ${r.error}`); return 2; }
        console.error(`[serve] target revived: ${r.forgotten} — the next obligation to it is attempted again`);
        return 0;
      }
      const { targets, count } = D.loadDeadTargets(root);
      if (!count) { console.error('no dead targets — every delivery destination is currently believed alive'); return 0; }
      console.error(`dead targets (${count}) — attempted once, parked forever; revive with --forget <url>:`);
      for (const [t, info] of Object.entries(targets)) console.error(`  ${t}\n    parked ${info.at} — ${info.reason}`);
      return 0;
    }
    if (sub === 'install') {
      const r = serveInstallUnit(root, { entry: path.resolve(process.argv[1] || 'src/index.js') });
      console.error(r.text);
      return r.ok ? 0 : 2;
    }
    if (sub === 'uninstall') {
      const candidates = [
        path.join(os.homedir(), '.config', 'systemd', 'user', 'buddy-serve.service'),
        path.join(os.homedir(), 'Library', 'LaunchAgents', 'com.engineer-buddy.serve.plist'),
      ];
      let removed = 0;
      for (const f of candidates) { try { fs.rmSync(f); removed += 1; console.error(`removed: ${f}`); } catch { /* not installed here */ } }
      if (!removed) console.error('nothing to remove — no unit found for this platform');
      if (removed) console.error('disable the running service first if it is loaded: systemctl --user disable --now buddy-serve.service');
      return 0;
    }
    if (sub === 'status') {
      const r = await C.controlRequest(root, 'status', { timeoutMs: 2000 });
      if (r.ok) {
        const s = r.status;
        console.error(`[serve] daemon up — boot ${s.bootId} · pid ${s.pid} · ${s.host} · v${s.version} · up ${Math.max(0, Math.round(s.uptimeMs / 1000))}s`);
        console.error(`  tick ${Math.round(s.tickMs / 1000)}s · goals ticker ${s.goalsTicker ? 'on' : 'off'} · ${s.paused ? 'PAUSED' : 'running'}${s.stopping ? ' · stopping' : ''}${s.restarts ? ` · ! ${s.restarts} unclean restart(s) in 10min` : ''}`);
        const d = s.delivery ?? {};
        console.error(`  obligations: ${d.total ?? 0} total — pending ${d.pending ?? 0} · claimed ${d.claimed ?? 0} · sent ${d.sent ?? 0} · failed ${d.failed ?? 0} · dead ${d.dead ?? 0} · unknown ${d.unknown ?? 0}${d.torn ? ` (ledger: ${d.torn} torn, ${d.giants} giant)` : ''}`);
        if (s.lastTick?.at) console.error(`  last tick: ${s.lastTick.at}${s.lastTick.error ? ` — ${s.lastTick.error}` : ''}${s.lastTick.paused ? ' (paused)' : ''}`);
        return 0;
      }
      // Unreachable — the file-level truth is still reportable. Enqueue worked
      // without a daemon all along; the backlog is a visible fact, not a loss.
      const lease = L.readLease(root);
      const restartRows = P.readJsonl(P.restartsPath(root), { maxRows: 200 }).rows;
      console.error('[serve] no daemon reachable — the plane holds its facts:');
      console.error(`  lease  : ${lease && L.leaseAlive(lease) ? `held by pid ${lease.pid} (heartbeat ${lease.heartbeatAt}) — alive but the control socket is down?` : 'free (no live owner)'}`);
      console.error('  backlog: ' + D.deliveryStatusText(root).split('\n').join('\n           '));
      const n = S.countRecentRestarts(restartRows);
      if (n) console.error(`  ! ${n} unclean restart(s) in the last 10 min${n >= S.RESTART_MAX ? ` — the boot guard refuses daemon starts until ${P.restartsPath(root)} is cleared` : ''}`);
      if (fs.existsSync(P.pausedPath(root))) console.error('  paused (marker present)');
      if (fs.existsSync(P.drainPath(root))) console.error(`  a drain was requested but nothing is running — remove ${P.drainPath(root)} or let the next boot consume it`);
      return 1;
    }
    console.error(`buddy: unknown serve subcommand "${sub}" — known: start | stop | status | pause | resume | drain | sweep | targets | install | uninstall`);
    return 2;
  } catch (e) {
    console.error(`buddy: serve failed honestly — ${e?.message || e}`);
    return 2;
  }
}

async function cmdGoals(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      dir: { type: 'string' },
      name: { type: 'string' },
      prompt: { type: 'string' },
      every: { type: 'string' },
      cron: { type: 'string' },
      at: { type: 'string' },
      'max-minutes': { type: 'string' },
      yolo: { type: 'boolean', default: false },
      fast: { type: 'boolean', default: false },
      all: { type: 'boolean', default: false },
      id: { type: 'string' },
      dry: { type: 'boolean', default: false },
      'timeout-minutes': { type: 'string' },
      allow: { type: 'string', multiple: true },
      'clear-allow': { type: 'boolean', default: false },
      notify: { type: 'string' },
      'clear-notify': { type: 'boolean', default: false },
    },
    allowPositionals: true,
  });
  const G = await import('./goals.js');
  const line = (s, n = 60) => G.oneLine(s, n);
  const root = values.dir ? path.resolve(values.dir) : process.cwd();
  const sub = String(positionals[0] ?? 'list').toLowerCase();
  try {
    if (sub === 'list' || sub === 'ls') {
      const l = G.loadGoals(root);
      console.error('\n' + G.goalsTableText(l.goals, l.problems) + '\n');
      return 0;
    }
    if (sub === 'add' || sub === 'set') {
      const { goal, problems } = G.addGoal(root, {
        name: values.name ?? positionals[1],
        prompt: values.prompt,
        everyMinutes: values.every,
        cron: values.cron,
        at: values.at,
        maxMinutes: values['max-minutes'],
        yolo: values.yolo === true,
      });
      const due = G.nextDue(goal);
      console.error(`goal added: ${goal.id} — ${line(goal.name, 40)}`);
      console.error(`  ${G.scheduleText(goal)} · max ${goal.maxMinutes}m/run${goal.yolo ? ' · YOLO (gates off — operator choice)' : ''}`);
      console.error(`  next: ${due ? due.toISOString() : '(never)'}`);
      console.error('  the wake is external — OS cron / GitHub Actions cron calls: buddy goals run --dir .');
      for (const p of problems) console.error(`! ${p}`);
      return 0;
    }
    if (sub === 'enable' || sub === 'disable') {
      const { goal } = G.setGoalEnabled(root, values.id ?? positionals[1], sub === 'enable');
      console.error(`goal ${sub}d: ${goal.id} — ${line(goal.name, 40)}`);
      return 0;
    }
    if (sub === 'remove' || sub === 'rm' || sub === 'del') {
      const { goal } = G.removeGoal(root, values.id ?? positionals[1]);
      console.error(`goal removed: ${goal.id} — ${line(goal.name, 40)}`);
      return 0;
    }
    if (sub === 'edit') {
      // v0.68.0 wave 4: the operator's finger on the unattended plane. The
      // agent has no path to this — goals.json is firewall-protected and an
      // unattended child's bash is denied by default, so the allowlist is
      // reachable only by whoever could already edit the store by hand.
      const { goal } = G.editGoal(root, values.id ?? positionals[1], {
        allow: values.allow ?? null,
        clearAllow: Boolean(values['clear-allow']),
        notify: values.notify ?? null,
        clearNotify: Boolean(values['clear-notify']),
      });
      console.error(`goal edited: ${goal.id} — ${line(goal.name, 40)}`);
      console.error(`  allow : ${Array.isArray(goal.allow) && goal.allow.length ? goal.allow.join(' · ') : '(none — unattended runs stay default-deny)'}`);
      console.error(`  notify: ${goal.notify ?? '(none)'}`);
      console.error('  reminder: settings.json deny rules and the .buddy/serve firewall outrank every allow rule.');
      try { appendEvent(root, { type: 'goalsEdit', id: goal.id, allowRules: Array.isArray(goal.allow) ? goal.allow.length : 0, notify: Boolean(goal.notify) }); } catch { /* best effort */ }
      return 0;
    }
    if (sub === 'history') {
      const rows = G.readHistory(root, { id: values.id ?? null, limit: 50 });
      if (!rows.length) { console.error('no goal runs recorded yet — history lands in .buddy/goals/history.jsonl after the first tick'); return 0; }
      for (const r of rows) {
        console.error(`${String(r.at).replace('T', ' ').slice(0, 19)}  ${line(`${r.name} (${r.id})`, 30).padEnd(31)} ${String(r.status).padEnd(9)} ${(Number(r.durationMs) / 1000).toFixed(1)}s${r.said ? ` — ${line(r.said, 70)}` : ''}${r.error ? ` — ${line(r.error, 70)}` : ''}`);
      }
      return 0;
    }
    if (sub === 'next') {
      const { goals, problems } = G.loadGoals(root);
      const nowMs = Date.now();
      const wakes = goals
        .map((g) => ({ g, d: G.nextDue(g, nowMs) }))
        .filter((r) => r.d)
        .sort((a, b) => a.d.getTime() - b.d.getTime());
      console.error(wakes.length ? `next wake: ${wakes[0].d.toISOString()}` : 'nothing will ever wake (no enabled goals, or all maxed out / held)');
      for (const { g, d } of wakes) console.error(`  ${d.toISOString().replace('T', ' ').slice(0, 16)}  ${g.id}  ${line(g.name, 28)} — ${G.scheduleText(g)}`);
      for (const p of problems) console.error(`! ${p}`);
      return 0;
    }
    if (sub === 'run') {
      if (values.dry === true) {
        // CLI-level dry run: a pure view over the exported nextDue — the tick
        // (and its runner) is never invoked, so "no runner was called" is true
        // BY CONSTRUCTION, not by promise.
        const { goals, problems } = G.loadGoals(root);
        const nowMs = Date.now();
        const due = goals
          .map((g) => ({ g, d: G.nextDue(g, nowMs) }))
          .filter((r) => r.d && r.d.getTime() <= nowMs)
          .sort((a, b) => a.d.getTime() - b.d.getTime());
        console.error(`dry run — ${due.length} goal(s) would fire now, no runner was called:`);
        for (const { g, d } of due) console.error(`  ${g.id} ${line(g.name, 32)} — ${G.scheduleText(g)} · overdue since ${d.toISOString()}`);
        for (const g of goals.filter((x) => x.hold)) console.error(`  HELD ${g.id} ${line(g.name, 32)} — ${g.hold}`);
        if (!due.length) console.error('  (nothing is due — the tick would be honestly idle)');
        for (const p of problems) console.error(`! ${p}`);
        return 0;
      }
      const tmo = Number(values['timeout-minutes']);
      const out = await G.runDueGoals(root, {
        fast: Boolean(values.fast),
        force: values.all ? (values.id ?? positionals[1] ?? true) : null,
        ...(Number.isFinite(tmo) && tmo >= 1 && tmo <= 720 ? { timeoutMs: tmo * 60000 } : {}),
      });
      console.error('\n' + G.runSummaryText(out));
      if (out.problems?.length) for (const p of out.problems) console.error(`! ${p}`);
      if (out.busy) return 3;
      if (out.failed > 0) return 2;
      if (out.passed === 0) return 1; // nothing scored (all skipped / idle) — honest, but not a pass
      return 0;
    }
    console.error(`buddy: unknown goal subcommand "${line(sub, 24)}" — known: list | set | edit | enable | disable | remove | run | history | next`);
    return 2;
  } catch (e) {
    console.error(`buddy: goals failed honestly — ${e?.message || e}`);
    return 2;
  }
}

// cmdWatch — v0.60.0 `buddy watch`: the background workspace watcher as a
// standalone CLI (the capability audit's gap #4, the surface for scripts and
// CI). Prints coalesced change rows — path + kind, FACTS ONLY (the file is
// never opened, the drill proves a canary body stays in zero bytes) — until
// Ctrl+C. --json emits one JSON object per row; junk flag values degrade to
// the watcher's own clamps (junk in, bounded budget out, named on stderr).
async function cmdWatch(argv) {
  const { startWorkspaceWatcher } = await import('./watch/watcher.js');
  let json = false;
  let debounceMs = 400;
  let maxEvents = 512;
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') json = true;
    else if (a === '--debounce') debounceMs = Number(argv[++i]);
    else if (a === '--max-events') maxEvents = Number(argv[++i]);
    else if (a === '-h' || a === '--help') {
      console.error('buddy watch [--json] [--debounce ms] [--max-events n] [dir] — watch a workspace; Ctrl+C to stop');
      return 2;
    } else rest.push(a);
  }
  const root = path.resolve(rest.length && typeof rest[0] === 'string' && rest[0] ? rest[0] : process.cwd());
  const w = startWorkspaceWatcher(root, {
    debounceMs,
    maxEvents,
    onFlush: ({ rows, suppressed }) => {
      try {
        for (const r of rows) {
          if (json) process.stdout.write(`${JSON.stringify({ at: new Date(r.at).toISOString(), path: r.path, kind: r.kind })}\n`);
          else console.log(`  ${new Date(r.at).toLocaleTimeString()}  ${r.kind === 'rename' ? 'create/remove' : 'modify      '}  ${r.path}`);
        }
        if (suppressed) console.log(`  ... +${suppressed} more suppressed (the drift cap)`);
      } catch {
        /* the printer can never take the watcher down */
      }
    },
  });
  if (!w.started) {
    console.error(`buddy watch: ${w.reason}`);
    return 2;
  }
  console.error(`buddy watch — ${root}`);
  console.error('  fs.watch recursive · facts only (path + kind, files are never read) · Ctrl+C to stop');
  process.on('SIGINT', () => {
    const s = w.stats;
    console.error(`\nbuddy watch — stopped · events=${s.eventsSeen} suppressed=${s.suppressed}`);
    w.stop();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    w.stop();
    process.exit(0);
  });
  await new Promise(() => {}); // run until signalled — a watcher is a long-running surface
  return 0;
}

// cmdRunAuto — v0.58.0 `run-auto`: the capability audit's gap #1. One
// command, a whole plan: plan once (or ADOPT the persisted .buddy/todo.json),
// then pick the next ready item → ONE focused turn (the real runOneShot —
// same router, same tools, same approval policy as `buddy -p`) → verify with
// the operator's declared command (npm test by default) → mark done or
// blocked → repeat until finished or the turn budget is spent. Every step
// is a bounded fact on stderr AND in .buddy/events.jsonl.
async function cmdRunAuto(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      p: { type: 'string' },
      'max-turns': { type: 'string' },
      'repair-turns': { type: 'string' },
      'resume-in-progress': { type: 'boolean', default: false },
      'verify-cmd': { type: 'string' },
      'verify-timeout-ms': { type: 'string' },
      safe: { type: 'boolean', default: false },
      yolo: { type: 'boolean', default: false },
      quiet: { type: 'boolean', default: false },
      config: { type: 'string' },
      dir: { type: 'string' },
    },
    allowPositionals: true,
  });
  const task = values.p || positionals.join(' ');
  if (!task || !task.trim()) {
    console.error('buddy: run-auto needs a task — buddy run-auto "make the failing test pass"');
    return 2;
  }
  const cfg = loadConfig({ file: values.config });
  const root = values.dir ? path.resolve(values.dir) : process.cwd();
  const maxTurns = Number.parseInt(values['max-turns'] ?? '', 10);
  const verifyTimeoutMs = Number.parseInt(values['verify-timeout-ms'] ?? '', 10);
  const requestedRepairs = Number(values['repair-turns'] ?? 0);
  const repairBudget = Number.isInteger(requestedRepairs) ? Math.max(0, Math.min(3, requestedRepairs)) : 0;
  const budget = Number.isFinite(maxTurns) && maxTurns >= 1 && maxTurns <= 100 ? maxTurns : 25;
  const vTimeout = Number.isFinite(verifyTimeoutMs) && verifyTimeoutMs >= 1000 ? verifyTimeoutMs : 300000;
  const verify = detectVerifyCmd(root, values['verify-cmd'] || null);

  console.error(`buddy run-auto — run-until-done (v${VERSION})`);
  console.error(`  task    : ${truncate(task, 100)}`);
  console.error(`  root    : ${root}`);
  console.error(`  budget  : ${budget} turns · verify: ${verify ?? '(none declared — a finished turn is accepted)'}`);
  console.error(`  plan    : .buddy/todo.json — an existing plan is ADOPTED, a fresh one is planned\n`);

  let lastVerifyTail = '';
  const router = buildRouter(cfg); // ONE carrier for the whole run — the
  // latency EMA, the pin and the effort ref stay shared across turns (the
  // v0.56 contract: REPL, one-shots and sub-agents share one object).
  const out = await runAutonomous({
    root,
    task,
    maxTurns: budget,
    maxRepairTurns: repairBudget,
    resumeInProgress: values['resume-in-progress'],
    verifyCmd: values['verify-cmd'] || null,
    verifyTimeoutMs: vTimeout,
    runOneTurn: async ({ phase, task: t, focus, turn, recovery }) => {
      const text = phase === 'plan' ? planPrompt(t, verify) : focusPrompt(t, focus, verify, recovery);
      if (phase === 'plan') console.error(`  [turn ${turn}] PLANNING — ask for the todo v2 plan, nothing else`);
      else console.error(`  [turn ${turn}] FOCUS #${focus.id} — ${truncate(String(focus.text), 80)}`);
      const r = await runOneShot({
        router,
        root,
        task: text,
        safe: Boolean(values.safe),
        yolo: Boolean(values.yolo),
        quiet: Boolean(values.quiet),
        config: cfg,
        outputFormat: 'text',
      });
      return { ok: Boolean(r?.said) };
    },
    runVerifyCmd: async (cmd) => {
      console.error(`  [verify] ${cmd}`);
      const v = runVerify(root, cmd, vTimeout);
      lastVerifyTail = v.tail || '';
      console.error(`  [verify] exit ${v.exitCode} in ${(v.durationMs / 1000).toFixed(1)}s — ${v.ok ? 'GREEN' : 'RED'}`);
      return v;
    },
    onEvent: (ev) => {
      if (ev.type === 'orchestratorPlan') console.error(`  [plan] ${ev.mode}${ev.items ? ` — ${ev.items} item(s)` : ''}`);
      if (ev.type === 'orchestratorResume') console.error(`  [resume] ${ev.items} interrupted item(s) reset to pending`);
      if (ev.type === 'orchestratorRetry') console.error(`  [retry] #${ev.focus} — repair ${ev.attempt}/${ev.maxRepairTurns}`);
      if (ev.type === 'orchestratorBlocked') {
        console.error(`  [blocked] #${ev.focus} — ${ev.reason}`);
        if (lastVerifyTail) {
          const tail = lastVerifyTail.trim().split('\n').slice(-4).map((l) => `      │ ${l}`).join('\n');
          console.error(`      verify tail (last 4 lines):\n${tail}`);
          lastVerifyTail = '';
        }
      }
      try {
        appendEvent(root, { ...ev, cmdLine: 'run-auto' });
      } catch {
        /* the audit trail is best effort at the edges — never break the loop */
      }
    },
  });

  const s = out.summary;
  console.error(`\nbuddy run-auto — ${s.plannedBy} plan: ${s.planned} item(s) · ${s.turns}/${s.maxTurns} turns · ${(s.durationMs / 1000).toFixed(1)}s`);
  for (const it of out.items) {
    const mark = it.status === 'done' ? '✔' : it.status === 'in_progress' ? '~' : '✘';
    console.error(`  ${mark} #${it.id} ${truncate(String(it.text), 72)}${it.notes ? `  (${it.notes})` : ''}`);
  }
  console.error(`  done ${s.done} (${s.verifiedByLoop} verified by this loop) · blocked ${s.blocked} · remaining ${s.remaining} · verify: ${s.verifyCmd ?? 'none'}`);
  console.error(`  facts : .buddy/events.jsonl (orchestrator*) · plan: .buddy/todo.json`);
  return s.blocked === 0 && s.remaining === 0 ? 0 : 1;
}

// Experimental local-only integration. Explicit flag acknowledges OpenHands
// headless auto-approval; it does not make this process or workspace isolated.
async function cmdSupervise(argv) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
    dir: { type: 'string' }, config: { type: 'string' }, 'verify-cmd': { type: 'string' },
    'allow-openhands-autoapprove': { type: 'boolean', default: false },
    'allow-unisolated-sdk': { type: 'boolean', default: false },
    'experimental-isolated-sdk': { type: 'boolean', default: false },
    persist: { type: 'boolean', default: false }, resume: { type: 'boolean', default: false }, 'offline-verify': { type: 'boolean', default: false },
    skill: { type: 'string', multiple: true }, mcp: { type: 'string', multiple: true }, 'list-capabilities': { type: 'boolean', default: false },
    'strict-sdk-actions': { type: 'boolean', default: false }, 'sdk-action-grant': { type: 'string', multiple: true }, 'sdk-file-path': { type: 'string', multiple: true },
    'supervisor-provider': { type: 'string', multiple: true }, 'policy-summary': { type: 'boolean', default: false },
    'supervisor-max-calls': { type: 'string' }, 'supervisor-max-bytes': { type: 'string' },
    'worker-timeout-ms': { type: 'string' }, 'verify-timeout-ms': { type: 'string' },
    retries: { type: 'string' },
  } });
  const task = positionals.join(' ').trim();
  if (values['list-capabilities']) { console.log(JSON.stringify(discoverSupervisorCapabilities(path.resolve(values.dir || process.cwd())), null, 2)); return 0; }
  if (!task || !values['verify-cmd'] || [values['allow-openhands-autoapprove'], values['allow-unisolated-sdk'], values['experimental-isolated-sdk']].filter(Boolean).length !== 1) {
    console.error('Usage: buddy supervise "task" --verify-cmd "operator command" (--experimental-isolated-sdk | --allow-unisolated-sdk | --allow-openhands-autoapprove) [--dir PATH] [--retries 0..3] [--strict-sdk-actions [--sdk-action-grant file-editor|terminal|promotion]...] [--sdk-file-path PATH]... [--supervisor-provider NAME]... [--policy-summary] [--supervisor-max-calls N] [--supervisor-max-bytes N]');
    console.error('WARNING: OpenHands headless auto-approves actions and is not sandboxed by Buddy. Use only a disposable isolated environment.');
    return 2;
  }
  const root = path.resolve(values.dir || process.cwd());
  const retries = Number(values.retries ?? 1);
  if (!Number.isInteger(retries) || retries < 0 || retries > 3) throw new Error('--retries must be an integer from 0 to 3');
  const verifyTimeout = Math.max(1000, Math.min(600000, Number(values['verify-timeout-ms']) || 300000));
  const workerTimeout = Math.max(1000, Math.min(3600000, Number(values['worker-timeout-ms']) || 600000));
  const workerMode = values['experimental-isolated-sdk'] ? 'sdk-isolated' : values['allow-unisolated-sdk'] ? 'sdk-local' : 'legacy';
  const verifyMode = values['offline-verify'] || workerMode === 'sdk-isolated' ? 'offline' : 'local';
  if (values['sdk-action-grant']?.length && !values['strict-sdk-actions']) throw new Error('--sdk-action-grant requires --strict-sdk-actions');
  const sdkActionGrants = values['strict-sdk-actions'] ? (values['sdk-action-grant'] || []) : null;
  const budgetNumber = (value, label) => {
    if (value === undefined) return null;
    if (!/^(0|[1-9][0-9]*)$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error(`invalid ${label}`);
    return Number(value);
  };
  const maxCalls = budgetNumber(values['supervisor-max-calls'], '--supervisor-max-calls');
  const maxBytes = budgetNumber(values['supervisor-max-bytes'], '--supervisor-max-bytes');
  const supervisorDisclosureBudget = maxCalls === null && maxBytes === null ? null : { maxCalls, maxBytes };
  console.error(verifyMode === 'offline' ? 'Verification: offline copied-workspace sandbox (Linux bubblewrap required; no fallback).' : 'WARNING: verification command runs on the host without isolation.');
  if (workerMode !== 'sdk-local' && (values.skill?.length || values.mcp?.length)) throw new Error('explicit skill and MCP selection requires SDK mode');
  if (workerMode !== 'legacy' && !process.stdin.isTTY) throw new Error('SDK action approval requires an interactive terminal; refusing unattended execution');
  console.error(workerMode === 'sdk-isolated' ? 'EXPERIMENTAL: Linux namespace worker and offline verifier. Not audited or suitable for hostile multi-tenant workloads; model-provider egress remains possible.' : workerMode === 'sdk-local' ? 'WARNING: SDK actions require approval, but local execution is NOT sandboxed and can access the host/network.' : 'WARNING: OpenHands headless auto-approves actions, inherits the environment and may access the host/network. Supervisor review is after execution.');
  const router = buildRouter(loadConfig({ file: values.config }));
  if (values['supervisor-provider']?.length) console.error('Supervisor provider restriction applies only to planner/reviewer calls; SDK worker and verification network access are not restricted.');
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
  const approveAction = async (actions, approvalSignal = controller.signal) => {
        if (!process.stdin.isTTY || controller.signal.aborted) return false;
        console.error('\nOPENHANDS ACTION APPROVAL (local execution is not sandboxed):');
        for (const action of actions) console.error(JSON.stringify(action, null, 2));
        const rl = createPromiseReadline({ input: process.stdin, output: process.stderr });
        try { return (await rl.question('Type yes to allow, anything else denies: ', { signal: approvalSignal })).trim().toLowerCase() === 'yes'; }
        catch { return false; } finally { rl.close(); }
  };
  try {
    let capabilities = null;
    if (values.skill?.length || values.mcp?.length) {
      capabilities = selectSupervisorCapabilities(root, { skillNames: values.skill || [], mcpNames: values.mcp || [] });
      const accepted = await approveAction([{ tool: 'capabilities', action: { warning: 'Selected skills are instructions. MCP servers execute code immediately and may access the host, network and SDK credentials.', ...capabilities } }]);
      if (!accepted) { console.error('Capability selection denied; nothing was started.'); return 1; }
    }
    const result = await runSupervisedTask({ root, task, router, verifyCmd: values['verify-cmd'], retries,
      workerTimeoutMs: workerTimeout, verifyTimeoutMs: verifyTimeout, signal: controller.signal, workerMode, verifyMode, persist: values.persist || values.resume, resume: values.resume,
      capabilities, capabilitiesApproved: Boolean(capabilities), approveAction, sdkActionGrants, capturePolicyDecisions: values['policy-summary'], sdkFilePaths: values['sdk-file-path'] || null, supervisorProviderGrants: values['supervisor-provider'] || null, supervisorDisclosureBudget,
      onPolicyDecision: (decision) => console.error(`  [capability policy] ${decision.outcome}: ${decision.reason}${decision.counts ? ` (skills ${decision.counts.skills}, MCP servers ${decision.counts.mcp})` : decision.phase ? ` (${decision.phase})` : ''}`),
      onEvent: (ev) => console.error(`  [supervisor] ${ev.type}${ev.id ? ` #${ev.id}` : ''}${ev.kind ? ` (${ev.kind}${ev.tool ? ` · ${ev.tool}` : ''})` : ''}${ev.reason ? ` — ${truncate(ev.reason, 300)}` : ''}`),
    });
    console.log(JSON.stringify(result, null, 2));
    console.error('Review the full diff yourself. Agent approval is not human approval; changes remain in the checkout.');
    return result.complete ? 0 : 1;
  } finally { process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt); }
}


async function cmdSelfAudit(argv) {
  const { values } = parseArgs({ args: argv, options: { dir: { type: 'string' }, json: { type: 'boolean', default: false } } });
  const report = await runSelfAudit({ root: path.resolve(values.dir || process.cwd()), version: VERSION });
  console.log(values.json ? JSON.stringify(report, null, 2) : renderSelfAudit(report));
  return report.summary.high > 0 ? 1 : 0;
}

function cmdToolsmith(argv) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { dir: { type: 'string' }, description: { type: 'string' }, install: { type: 'boolean', default: false }, force: { type: 'boolean', default: false } } });
  const name = positionals[0];
  if (!name) { console.error('Usage: buddy toolsmith <name> [--description "what it does"] [--dir PATH] [--install] [--force]'); return 2; }
  try {
    const out = scaffoldUserTool({ root: path.resolve(values.dir || process.cwd()), name, description: values.description || '', install: values.install, force: values.force });
    console.log(JSON.stringify(out, null, 2));
    console.log(out.installed ? 'Installed under .buddy/tools — the next session will load it (approval-gated).' : 'Staged under .buddy/toolsmith — NOT loaded. Review it, run its test, then re-run with --install.');
    return 0;
  } catch (e) {
    console.error(`toolsmith: ${e.message}`);
    return 2;
  }
}

async function cmdCapabilities(argv) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { category: { type: 'string' }, 'check-local': { type: 'boolean', default: false }, discover: { type: 'boolean', default: false }, runtime: { type: 'boolean', default: false }, dir: { type: 'string' }, config: { type: 'string' } } });
  if (positionals.length) { console.error('Usage: buddy capabilities [--category NAME] [--check-local] [--discover] [--runtime] [--dir PATH] [--config PATH]'); return 2; }
  const root = path.resolve(values.dir || process.cwd());
  let capabilities;
  try { capabilities = createBuiltinCapabilityRegistry().list({ category: values.category }); if (values['check-local']) capabilities = capabilities.map(entry => ({ ...entry, localInspection: inspectCapabilityFiles(entry) })); }
  catch (e) { console.error(`Cannot list capabilities: ${e.message}`); return 2; }
  const discovery = values.discover ? discoverLocalCapabilityMetadata({ root, config: loadConfig({ file: values.config }) }) : undefined;
  const runtime = values.runtime ? await buildRuntimeCapabilities({ root, version: VERSION }) : undefined;
  console.log(JSON.stringify({ schemaVersion: CAPABILITY_SCHEMA_VERSION, notice: runtime ? 'Curated metadata + live runtime manifest; listing does not authorize.' : 'Curated metadata only; availability and authorization are not evaluated.', capabilities, ...(discovery ? { discovery } : {}), ...(runtime ? { runtime, prompt: renderRuntimeManifest(runtime) } : {}) }, null, 2));
  return 0;
}

function readStdinText() {
  try { return fs.readFileSync(0, 'utf8'); } catch { return ''; }
}

function cliTimeout(v, fallback = 15000) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(60000, Math.max(1000, Math.round(n)));
}

function cliRegistry() {
  const config = loadConfig();
  const router = buildRouter(config);
  return { config, router, registry: router.registry };
}

async function cmdProviders(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      json: { type: 'boolean', default: false },
      all: { type: 'boolean', default: false },
      probe: { type: 'boolean', default: false },
      stdin: { type: 'boolean', default: false },
      account: { type: 'string' },
      timeout: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  const [action = 'list', id] = positionals;
  if (values.help) {
    console.log(`Usage:
  buddy providers [list] [--json] [--all] [--probe] [--timeout ms]
  buddy providers show <id> [--json]
  buddy providers enable <id> | disable <id>
  buddy providers key <id> --stdin [--account <cloudflare-account-id>]
  buddy providers clear-key <id>
  buddy providers verify <id> [--timeout ms]
  buddy providers probe <id> [--timeout ms]
  buddy providers probe --all [--json] [--timeout ms]

Keys are never accepted as command-line arguments. Pipe them on stdin:
  printf '%s' "$GROQ_API_KEY" | buddy providers key groq --stdin
Or export the env var named in the provider table.`);
    return 0;
  }
  const { router, registry } = cliRegistry();
  const timeoutMs = cliTimeout(values.timeout);

  if (action === 'list' || action === 'ls') {
    if (values.probe) {
      const results = await registry.probeAll({ router, onlyKeyless: !values.all, timeoutMs });
      if (values.json) {
        console.log(JSON.stringify({ probes: results, providers: registry.statusRows({ router }) }, null, 2));
        return 0;
      }
      console.log(renderProbeResults(results));
      console.log('');
    }
    const rows = registry.statusRows({ router });
    if (values.json) console.log(JSON.stringify(rows, null, 2));
    else console.log(renderProviders(rows, { all: values.all }));
    return 0;
  }
  if (action === 'show') {
    if (!id) { console.error('Usage: buddy providers show <id>'); return 2; }
    const view = providerView(registry, id, { router });
    if (!view) { console.error(`unknown provider: ${id}`); return 2; }
    if (values.json) console.log(JSON.stringify(view, null, 2));
    else console.log(renderProviderDetail(view));
    return 0;
  }
  if (action === 'enable' || action === 'disable') {
    if (!id) { console.error(`Usage: buddy providers ${action} <id>`); return 2; }
    try {
      registry.setEnabled(id, action === 'enable');
      const view = providerView(registry, id, { router });
      console.log(`${action}d ${id}${view ? ` — ${view.status}${view.auth?.required && !view.auth?.present ? ' (credential still missing)' : ''}` : ''}`);
      return 0;
    } catch (e) {
      console.error(e.message || String(e));
      return 2;
    }
  }
  if (action === 'key') {
    if (!id) { console.error('Usage: buddy providers key <id> --stdin'); return 2; }
    if (!registry.definition(id)) { console.error(`unknown provider: ${id}`); return 2; }
    if (!values.stdin) {
      console.error('Refusing to read a key from a terminal argument. Pipe it on stdin and pass --stdin:\n  printf \'%s\' "$GROQ_API_KEY" | buddy providers key groq --stdin');
      return 2;
    }
    const value = readStdinText().trim();
    if (!value) { console.error('no key on stdin'); return 2; }
    try {
      const res = setProviderSecret(process.cwd(), id, { apiKey: value, accountId: values.account });
      console.log(`stored ${res.stored.join(', ')} for ${id} in .buddy/inference/secrets.json (mode 0600)`);
      return 0;
    } catch (e) {
      console.error(e.message || String(e));
      return 2;
    }
  }
  if (action === 'clear-key') {
    if (!id) { console.error('Usage: buddy providers clear-key <id>'); return 2; }
    console.log(clearProviderSecret(process.cwd(), id) ? `cleared stored key for ${id}` : `no stored key for ${id}`);
    return 0;
  }
  if (action === 'verify' || action === 'probe') {
    if (!id && action === 'probe' && values.all) {
      const results = await registry.probeAll({ router, onlyKeyless: false, timeoutMs });
      if (values.json) console.log(JSON.stringify(results, null, 2));
      else console.log(renderProbeResults(results));
      return results.every((r) => r.ok) ? 0 : 1;
    }
    if (!id) { console.error(`Usage: buddy providers ${action} <id>`); return 2; }
    const result = action === 'verify'
      ? await verifyDiscoveredProvider(registry, id, { timeoutMs })
      : await registry.probe(id, { router, timeoutMs });
    if (values.json) console.log(JSON.stringify(result, null, 2));
    else console.log(renderProbeResults([{ id, ...result }]));
    return result.ok ? 0 : 1;
  }
  console.error(`unknown providers action: ${action}`);
  return 2;
}

function cmdModels(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      json: { type: 'boolean', default: false },
      provider: { type: 'string' },
      capability: { type: 'string' },
      free: { type: 'boolean', default: false },
      available: { type: 'boolean', default: false },
      select: { type: 'boolean', default: false },
      task: { type: 'string' },
      vision: { type: 'boolean', default: false },
      'needs-tools': { type: 'boolean', default: false },
      'min-context': { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log(`Usage:
  buddy models [query] [--provider ID] [--capability vision|tools|reasoning|coding|embeddings]
               [--free] [--available] [--json]
  buddy models --select --task coding [--vision] [--needs-tools] [--min-context N] [--json]

Models are catalogue entries; a model is only usable when its provider has a
resolved credential and its endpoint answers. --available hides models whose
provider gateway is not currently built.`);
    return 0;
  }
  const { router, registry } = cliRegistry();
  const query = positionals.join(' ').trim();
  if (values.select) {
    const selection = router.inference.explain({
      task: values.task || query,
      hasImages: values.vision,
      needsTools: values['needs-tools'],
      minContext: Number(values['min-context']) || 0,
    });
    if (values.json) console.log(JSON.stringify(selection, null, 2));
    else {
      console.log(`task: ${selection.task} · required context: ~${selection.requiredContext} tok`);
      console.log(`chain: ${selection.chain.join(' → ') || '(none)'}`);
      for (const s of selection.selected) console.log(`  ${s.provider.padEnd(16)} ${s.model}  score=${s.score}  ${s.reasons.join(', ')}`);
      if (!selection.chain.length) console.log(`reason: ${selection.reason}`);
    }
    return 0;
  }
  const rows = registry.models({
    provider: values.provider || null,
    capability: values.capability || null,
    query,
    free: values.free ? true : null,
    availableOnly: values.available,
  });
  if (values.json) console.log(JSON.stringify(rows, null, 2));
  else console.log(renderModels(rows));
  return 0;
}

async function cmdDiscover(argv) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: {
      apply: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      timeout: { type: 'string' },
      source: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log(`Usage: buddy discover [--apply] [--json] [--source ID] [--timeout ms]

Reads public free-model catalogues (freeai.today, awesome-free-ai,
free-llm-api-hub, free-llm-api-deals, free-llm-gateway and the awesome READMEs).
Nothing is enabled automatically. --apply writes actionable entries to
.buddy/inference/catalogue.json as UNVERIFIED; then run
\`buddy providers verify <id>\` and \`buddy providers enable <id>\`.`);
    return 0;
  }
  const sources = values.source ? DISCOVERY_SOURCES.filter((s) => s.id === values.source) : DISCOVERY_SOURCES;
  if (!sources.length) { console.error(`unknown discovery source: ${values.source}`); return 2; }
  const report = await runDiscovery({ root: process.cwd(), sources, timeoutMs: cliTimeout(values.timeout, 20000) });
  const applied = values.apply ? applyDiscoveries(process.cwd(), report) : null;
  if (values.json) {
    console.log(JSON.stringify({ ...report, applied }, null, 2));
  } else {
    console.log(renderDiscovery(report));
    if (applied) console.log(`\napplied: ${applied.added} new UNVERIFIED providers, ${applied.observed} observations, ${applied.skipped} skipped (no endpoint)`);
  }
  return report.summary.sourcesOk > 0 ? 0 : 1;
}

async function main() {
  const [cmd, ...argv] = process.argv.slice(2);
  try {
    // --version / -v answer before ANY dispatch: the flags-first route below would
    // otherwise feed '--version' to cmdChat's STRICT parseArgs, which never knew the
    // option — `buddy --version` died with ERR_PARSE_ARGS_UNKNOWN_OPTION instead of
    // printing the version (the crash the live session caught). Bare semver on stdout,
    // machine-parseable — the banner on stderr is for humans, this is for scripts.
    if (cmd === '--version' || cmd === '-v') { console.log(VERSION); return 0; }
    if (cmd === undefined || cmd === 'chat') {
      await cmdChat(argv); // returns immediately by design — the REPL owns the process from here
      return 0;            // quitting happens in the REPL's own close handler ("bye" + exit 0)
    }
    if (cmd === '-p' || cmd === '--prompt' || cmd === 'run') process.exit(await cmdChat(argv, { oneShot: true }));
    if (cmd === 'run-auto') process.exit(await cmdRunAuto(argv));
    if (cmd === 'supervise') process.exit(await cmdSupervise(argv));
    if (cmd === 'capabilities') process.exit(await cmdCapabilities(argv));
    if (cmd === 'self-audit' || cmd === 'selfaudit') process.exit(await cmdSelfAudit(argv));
    if (cmd === 'toolsmith') process.exit(cmdToolsmith(argv));
    if (cmd === 'watch') process.exit(await cmdWatch(argv));
    // Flags-first invocations (e.g. `buddy -c -p "task"`, `buddy -r name`, `buddy --safe -p "…"`)
    // used to fall through to usage() because argv[0] isn't a command word. Route the FULL
    // arg vector to cmdChat — its own parser + TTY detection decide one-shot vs interactive.
    if (typeof cmd === 'string' && cmd.startsWith('-') && cmd !== '-h' && cmd !== '--help') {
      process.exit(await cmdChat(process.argv.slice(2)));
    }
    if (cmd === 'init') process.exit(await cmdInit(argv));
    if (cmd === 'pr-review') process.exit(await cmdPrReview(argv));
    if (cmd === 'fix-issue') process.exit(await cmdFixIssue(argv));
    if (cmd === 'dep-audit') process.exit(await cmdDepAudit(argv));
    if (cmd === 'triage') process.exit(await cmdTriage(argv));
    if (cmd === 'release-notes') process.exit(await cmdReleaseNotes(argv));
    if (cmd === 'doctor') process.exit(await cmdDoctor(argv));
    if (cmd === 'providers' || cmd === 'provider') process.exit(await cmdProviders(argv));
    if (cmd === 'models') process.exit(cmdModels(argv));
    if (cmd === 'discover') process.exit(await cmdDiscover(argv));
    if (cmd === 'benchmark') process.exit(await cmdBenchmark(argv));
    if (cmd === 'goals' || cmd === 'goal') process.exit(await cmdGoals(argv));
    if (cmd === 'channel' || cmd === 'channels') process.exit(await cmdChannel(argv));
    if (cmd === 'serve') process.exit(await cmdServe(argv));
    if (cmd === 'lesson' || cmd === 'lessons') process.exit(await cmdLessons(argv));
    if (cmd === 'telemetry' || cmd === 'metrics') process.exit(await cmdTelemetry(argv));
    if (cmd === 'notebook' || cmd === 'nb') process.exit(await cmdNotebook(argv));
    if (cmd === 'voice') process.exit(await cmdVoice(argv));
    if (cmd === 'ask') process.exit(await cmdAsk(argv));
    if (cmd === 'mcp-serve') process.exit(await cmdMcpServe(argv));
    if (cmd === 'import') process.exit(await cmdImport(argv));
    if (cmd === 'update') process.exit(await cmdUpdate(argv));
    usage();
    process.exit(2);
  } catch (e) {
    // A strict parser choked on the flag vector — a TEACHING refusal, never a stack.
    // The user typo'd a flag (or forgot a value); a raw TypeError through Node's
    // internals teaches nothing. Name the flag, point at -h, exit 2. One catch site
    // covers EVERY subcommand parser (chat, watch, run-auto, …) — they all bubble here.
    if (e && typeof e.code === 'string' && e.code.startsWith('ERR_PARSE_ARGS_')) {
      const unknown = /Unknown option '([^']+)'/.exec(e.message || '');
      const missing = /^Option '([^' <]+)/.exec(e.message || '');
      warn(unknown
        ? `unknown flag '${unknown[1]}' — 'buddy -h' lists the commands; a dash-leading VALUE goes after '--'`
        : missing
          ? `flag '${missing[1]}' needs a value — place it right after the flag; 'buddy -h' lists the commands`
          : `bad flag vector — 'buddy -h' lists the commands`);
      process.exit(2);
    }
    warn(e instanceof BuddyError ? `${e.code}: ${e.message}` : e.stack || e.message);
    process.exit(e instanceof BuddyError && e.code === 'ALL_GATEWAYS_FAILED' ? 0 : 2);
  }
}

// Surface async crashes loudly instead of letting the process die silently mid-session.
process.on('unhandledRejection', (e) => {
  console.error('[buddy] async error:', (e && (e.stack || e.message)) || e);
});

main();
