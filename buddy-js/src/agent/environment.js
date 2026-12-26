// environment.js — the small, factual "where am I?" block every turn sees.
//
// The model's training cutoff is not a clock. Codex, Gemini CLI and OpenCode
// all inject the current date (and usually the workspace) into the prompt;
// without it a model asked "what is today?" confidently answers 2025.
//
// This block is deliberately facts-only: no instructions that could be
// confused with the user's task, no secrets, no full file tree.
import os from 'node:os';
import path from 'node:path';

const DEFAULT_TIMEZONE = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
})();

function dateParts(now, timeZone) {
  const opts = { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' };
  const parts = new Intl.DateTimeFormat('en-CA', opts).formatToParts(now);
  const get = (type) => parts.find((p) => p.type === type)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function humanDate(now, timeZone) {
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone,
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(now);
  } catch {
    return now.toISOString();
  }
}

function sandboxLine(sandbox) {
  if (!sandbox) return 'off (no sandbox context)';
  if (sandbox.mode === 'danger-full-access') return 'DANGER — full access (no filesystem or network confinement)';
  if (!sandbox.enabled) return 'off (/sandbox on enables the model-command sandbox)';
  const backend = sandbox.backend || sandbox.capability?.kind || 'unknown';
  const mode = sandbox.mode || 'workspace-write';
  const net = (sandbox.networkIsolated ?? sandbox.capability?.ok) ? 'network off' : 'network NOT isolated';
  const fs = sandbox.fsRestricted ? 'writes confined to workspace/temp' : 'filesystem not confined';
  return `${mode} · ${backend} · ${net} · ${fs}`;
}

function rootsLine(root, extraRoots = []) {
  const rows = [{ alias: '.', path: root, mode: 'rw' }];
  for (const r of extraRoots) {
    if (!r?.path) continue;
    rows.push({ alias: r.alias || path.basename(r.path), path: r.path, mode: r.mode || 'rw' });
  }
  return rows.map((r) => `${r.alias}${r.alias === '.' ? '' : '/'} → ${r.path} (${r.mode})`).join(' · ');
}

/**
 * Build the per-turn environment block.
 *
 * @param {object} [opts]
 * @param {string} [opts.root] workspace root
 * @param {Array<{alias:string,path:string,mode?:string}>} [opts.extraRoots]
 * @param {object|null} [opts.sandbox] makeSandboxContext result
 * @param {string} [opts.version] Buddy version
 * @param {string} [opts.timeZone] IANA timezone (tests inject UTC)
 * @param {Date} [opts.now] clock (tests inject a fixed date)
 * @param {string} [opts.platform]
 * @param {boolean} [opts.lsp]
 * @param {number} [opts.toolCount]
 */
export function buildEnvironmentContext({
  root = process.cwd(),
  extraRoots = [],
  sandbox = null,
  version = '',
  timeZone = DEFAULT_TIMEZONE,
  now = new Date(),
  platform = process.platform,
  lsp = null,
  toolCount = null,
} = {}) {
  const lines = [
    '## Environment',
    `- Current date: ${dateParts(now, timeZone)} (${humanDate(now, timeZone)})`,
    `- Timezone: ${timeZone}`,
    `- Working directory: ${root}`,
    `- Workspace roots: ${rootsLine(root, extraRoots)}`,
    `- Platform: ${platform} · Node ${process.versions?.node || '?'}`,
    `- Sandbox: ${sandboxLine(sandbox)}`,
  ];
  if (version) lines.push(`- Buddy version: ${version}`);
  if (Number.isFinite(toolCount)) lines.push(`- Registered tools: ${toolCount}`);
  if (lsp !== null) lines.push(`- LSP: ${lsp ? 'on (spawns the repo language server on demand)' : 'off'}`);
  lines.push(
    '',
    'Use the date above for anything time-sensitive. Do not assume your training cutoff is the current date.',
    'If the user names an absolute path outside these roots, use workspace_add (read-only when reviewing) instead of telling them to relaunch Buddy in that directory.'
  );
  return lines.join('\n');
}

/** Compact environment facts for `buddy capabilities --runtime`. */
export function runtimeEnvironment({ root = process.cwd(), sandbox = null, now = new Date(), timeZone = DEFAULT_TIMEZONE } = {}) {
  return {
    cwd: root,
    home: os.homedir(),
    platform: process.platform,
    node: process.versions?.node || null,
    timezone: timeZone,
    date: dateParts(now, timeZone),
    sandbox: sandbox
      ? {
          enabled: Boolean(sandbox.enabled),
          backend: sandbox.backend || sandbox.capability?.kind || 'unknown',
          capability: sandbox.capability || null,
          filesystemRestricted: Boolean(sandbox.fsRestricted),
          networkIsolated: Boolean(sandbox.networkIsolated ?? sandbox.capability?.ok),
        }
      : null,
  };
}
