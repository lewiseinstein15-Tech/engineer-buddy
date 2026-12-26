// selfaudit.js — evidence-based gap report. No model call, no edits.
//
// The point is to stop Buddy from inventing capabilities or "improvements".
// Every finding names the file/event that proves it and the concrete fix.
import fs from 'node:fs';
import path from 'node:path';
import { buildRuntimeCapabilities } from './capabilities/runtime.js';

function readJsonLines(file, max = 5000) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-max).flatMap((line) => {
      try { return [JSON.parse(line)]; } catch { return []; }
    });
  } catch {
    return [];
  }
}

function readText(file, max = 200000) {
  try { return fs.readFileSync(file, 'utf8').slice(0, max); } catch { return ''; }
}

/**
 * @param {{root?: string, version?: string}} opts
 * @returns {Promise<{generatedAt:string, root:string, summary:object, gaps:Array, evidence:object}>}
 */
export async function runSelfAudit({ root = process.cwd(), version = '' } = {}) {
  const abs = path.resolve(root);
  const gaps = [];
  const add = (severity, title, evidence, fix) => gaps.push({ severity, title, evidence, fix });

  let runtime = null;
  try {
    runtime = await buildRuntimeCapabilities({ root: abs, version });
  } catch (e) {
    add('high', 'Runtime manifest could not be built', e.message, 'Fix the session assembly error before trusting any capability claim.');
  }

  const readme = readText(path.join(abs, 'README.md'));
  const pkg = (() => {
    try { return JSON.parse(readText(path.join(abs, 'package.json'))); } catch { return null; }
  })();
  const events = readJsonLines(path.join(abs, '.buddy', 'events.jsonl'));
  const errors = events.filter((e) => e?.type === 'error' || e?.level === 'error');
  const failedTools = events.filter((e) => e?.type === 'tool' && /^ERROR|BLOCKED|FAILED/i.test(String(e.observation || '')));

  if (runtime) {
    if (!runtime.sandbox.networkIsolated) {
      add('high', 'Model-driven commands are not network-isolated', `sandbox=${runtime.sandbox.mode} backend=${runtime.sandbox.backend}`, 'Install bubblewrap (bwrap) on Linux or use macOS sandbox-exec; on Windows use /sandbox profile in a container. Do not claim isolation.');
    }
    if (!runtime.sandbox.filesystemRestricted && runtime.sandbox.mode !== 'off') {
      add('high', 'Sandbox mode is on but filesystem writes are not confined', `backend=${runtime.sandbox.backend}`, 'Use bubblewrap or macOS sandbox-exec; the unshare fallback only isolates the network. A container is the strongest option.');
    }
    if (!runtime.tools.some((t) => t.name === 'workspace_add')) {
      add('medium', 'No workspace_add tool in the live registry', 'runtime.tools lacks workspace_add', 'Register workspace_add in buildLocalTools so cross-directory review does not require a relaunch.');
    }
    if (!runtime.tools.some((t) => t.name === 'harness_inspect')) {
      add('medium', 'No self-inventory tool in the live registry', 'runtime.tools lacks harness_inspect', 'Register harness_inspect so the model can inspect its real tool surface.');
    }
    if (runtime.limitations?.length) {
      for (const limitation of runtime.limitations) add('medium', `Runtime limitation: ${limitation.slice(0, 90)}`, limitation, 'State this limitation honestly instead of claiming the missing capability.');
    }
  }

  if (errors.length) {
    add('medium', `${errors.length} error event${errors.length === 1 ? '' : 's'} in the event log`, `.buddy/events.jsonl (last ${events.length} events)`, 'Read the newest error events, reproduce the turn, and fix the cause rather than adding a workaround.');
  }
  if (failedTools.length) {
    add('low', `${failedTools.length} tool observation${failedTools.length === 1 ? '' : 's'} look like failures`, '.buddy/events.jsonl', 'Inspect the named tool calls; a repeated failure is a harness gap, not a model failure.');
  }
  if (pkg?.scripts?.test && !fs.existsSync(path.join(abs, 'test'))) {
    add('medium', 'package.json declares a test script but there is no test directory', 'package.json scripts.test', 'Add tests or remove the script; an untested claim is not evidence.');
  }
  if (!readme) add('low', 'README.md is missing', abs, 'Write a README that states the real install, test and safety contract.');

  const summary = {
    gaps: gaps.length,
    high: gaps.filter((g) => g.severity === 'high').length,
    medium: gaps.filter((g) => g.severity === 'medium').length,
    low: gaps.filter((g) => g.severity === 'low').length,
    tools: runtime?.counts?.tools ?? null,
    sandbox: runtime?.sandbox?.mode ?? null,
    events: events.length,
  };
  return {
    generatedAt: new Date().toISOString(),
    root: abs,
    summary,
    gaps,
    evidence: {
      packageVersion: pkg?.version ?? null,
      runtime: runtime ? { counts: runtime.counts, sandbox: runtime.sandbox, roots: runtime.workspace?.roots } : null,
      eventLog: fs.existsSync(path.join(abs, '.buddy', 'events.jsonl')),
      readme: Boolean(readme),
    },
  };
}

export function renderSelfAudit(report) {
  const lines = [
    `# Buddy self-audit — ${report.root}`,
    '',
    `${report.summary.gaps} gap${report.summary.gaps === 1 ? '' : 's'} (${report.summary.high} high, ${report.summary.medium} medium, ${report.summary.low} low) · tools ${report.summary.tools ?? '?'} · sandbox ${report.summary.sandbox ?? '?'}`,
  ];
  if (!report.gaps.length) lines.push('', 'No evidence-backed gaps found.');
  for (const g of report.gaps) {
    lines.push('', `## [${g.severity}] ${g.title}`, `Evidence: ${g.evidence}`, `Fix: ${g.fix}`);
  }
  return lines.join('\n');
}
