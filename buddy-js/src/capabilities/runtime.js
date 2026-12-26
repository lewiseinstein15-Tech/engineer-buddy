// runtime.js — the REAL capability manifest: what this checkout can do right
// now, not what the curated registry says a category could do. `buddy
// capabilities --runtime` and `buddy doctor --json` both read this object.
import path from 'node:path';
import { runtimeEnvironment } from '../agent/environment.js';
import { getChatSetting, resolveToolCallCap, resolveTurnBudget } from '../settings.js';
import { MAX_EXTRA_ROOTS } from '../tools/roots.js';

function toolSummary(t) {
  return {
    name: t.name,
    risk: t.risky ? 'high' : 'normal',
    gated: typeof t.riskyWhen === 'function' ? 'per-call' : t.risky ? 'always' : 'never',
    maxCalls: Number.isFinite(t.maxCalls) ? t.maxCalls : null,
    description: String(t.description || '').replace(/\s+/g, ' ').trim().slice(0, 240),
  };
}

function rootRows(scope) {
  const rows = [{ alias: '.', path: scope.root, mode: 'rw' }];
  for (const [alias, repo] of scope.extra) rows.push({ alias, path: repo.root, mode: scope.rootMode(alias) });
  return rows;
}

/**
 * Build a manifest from the same assembly path a session uses. MCP is skipped
 * deliberately: a manifest command must not start network servers. LSP hubs
 * are lazy and do not spawn until a tool asks for diagnostics.
 */
export async function buildRuntimeCapabilities({ root = process.cwd(), version = '', now = new Date(), timeZone } = {}) {
  const absRoot = path.resolve(root);
  // Lazy import avoids a cycle: repl -> selfaudit -> runtime -> repl.
  const { makeScopeAndTools } = await import('../terminal/repl.js');
  const session = await makeScopeAndTools({ root: absRoot, directToolGrants: [] });
  const { scope, tools, sandbox, lsp, skills, plugins } = session;
  const toolCap = resolveToolCallCap(getChatSetting(absRoot, 'toolCallCap'));
  const turnBudget = resolveTurnBudget(getChatSetting(absRoot, 'maxSteps'));
  const env = runtimeEnvironment({ root: absRoot, sandbox, now, timeZone });
  const names = tools.map(toolSummary);
  const roots = rootRows(scope);
  const sandboxActive = Boolean(sandbox?.enabled);
  const sandboxState = {
    mode: sandbox?.mode || (sandboxActive ? 'workspace-write' : 'off'),
    enabled: sandboxActive,
    backend: sandbox?.backend || 'none',
    filesystemRestricted: sandboxActive && Boolean(sandbox?.fsRestricted),
    networkIsolated: sandboxActive && Boolean(sandbox?.networkIsolated ?? sandbox?.capability?.ok),
    detail: sandbox?.capability?.detail || null,
    bindRoots: Array.isArray(sandbox?.bindRoots) ? sandbox.bindRoots : [],
  };
  return {
    schemaVersion: 1,
    generatedAt: now.toISOString(),
    version: version || null,
    environment: { ...env, timezone: timeZone || env.timezone },
    workspace: { root: absRoot, roots, extraRootCap: MAX_EXTRA_ROOTS },
    tools: names,
    counts: { tools: names.length, skills: skills?.length || 0, plugins: plugins?.length || 0 },
    limits: {
      toolCallCap: Number.isFinite(toolCap.cap) ? toolCap.cap : null,
      turnBudget: Number.isFinite(turnBudget.budget) ? turnBudget.budget : turnBudget.budget === null ? null : 'unlimited',
      notes: [toolCap.note, turnBudget.note].filter(Boolean),
    },
    sandbox: sandboxState,
    lsp: { enabled: Boolean(lsp?.on), servers: lsp?.servers || null },
    limitations: [
      ...(sandboxState.filesystemRestricted ? [] : ['Filesystem writes are not confined by a sandbox backend on this machine.']),
      ...(sandboxState.networkIsolated ? [] : ['Network isolation is unavailable; model-driven commands can reach the network.']),
      'LSP and MCP servers are host child processes; they are not covered by the bash sandbox.',
    ],
  };
}

/** Compact text block suitable for a system prompt or a human status card. */
export function renderRuntimeManifest(manifest) {
  const lines = [
    `## Runtime capability manifest`,
    `- Date: ${manifest.environment.date} (${manifest.environment.timezone})`,
    `- Workspace: ${manifest.workspace.root}`,
    `- Roots: ${manifest.workspace.roots.map((r) => `${r.alias}${r.alias === '.' ? '' : '/'} ${r.path} (${r.mode})`).join(' · ')}`,
    `- Sandbox: ${manifest.sandbox.mode} · ${manifest.sandbox.backend} · fs ${manifest.sandbox.filesystemRestricted ? 'confined' : 'NOT confined'} · net ${manifest.sandbox.networkIsolated ? 'off' : 'NOT isolated'}`,
    `- Tools (${manifest.counts.tools}): ${manifest.tools.map((t) => t.name).join(', ')}`,
    `- Limits: tool calls ${manifest.limits.toolCallCap ?? 'unlimited'} · turn budget ${manifest.limits.turnBudget ?? 'preset'}`,
  ];
  if (manifest.limitations.length) lines.push(`- Limits to state honestly: ${manifest.limitations.join(' ')}`);
  return lines.join('\n');
}
