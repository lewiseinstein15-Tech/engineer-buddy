// Narrow fail-closed policy for operator-selected supervisor skills and MCP.
// This is not a policy for ordinary Buddy tools, provider egress or host OS.
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { loadPermissions, evaluatePermission } from '../permissions.js';
import { selectSupervisorCapabilities } from '../agent/supervisor-capabilities.js';

function record(reason, outcome, counts = { skills: 0, mcp: 0 }, selectionHash = null) {
  return Object.freeze({ schemaVersion: 1, decisionId: randomUUID(), timestamp: new Date().toISOString(),
    policy: 'supervisor-selected-capabilities', outcome, reason, counts: Object.freeze(counts), selectionHash });
}

// Returns a bounded decision without including names, bodies, commands, paths,
// config or rule contents. The digest is correlatable and is not anonymization.
export function evaluateSupervisorCapabilitySelection({ root, capabilities, approved, workerMode, permissions } = {}) {
  if (workerMode !== 'sdk-local') return record('unsupported_worker', 'deny');
  if (approved !== true) return record('approval_required', 'deny');
  if (!capabilities || !Array.isArray(capabilities.skills) || !capabilities.mcpConfig || !capabilities.mcpConfig.mcpServers || typeof capabilities.mcpConfig.mcpServers !== 'object' || Array.isArray(capabilities.mcpConfig.mcpServers)) return record('invalid_selection', 'deny');
  const skills = capabilities.skills.map(s => s?.name);
  const mcp = Object.keys(capabilities.mcpConfig.mcpServers);
  if (skills.length > 5 || mcp.length > 3 || skills.some(s => typeof s !== 'string')) return record('invalid_selection', 'deny');
  let current;
  try { current = selectSupervisorCapabilities(root, { skillNames: skills, mcpNames: mcp }); }
  catch { return record('unavailable_or_incompatible', 'deny'); }
  if (!isDeepStrictEqual(capabilities, current)) return record('selection_changed', 'deny');
  let p;
  try { p = permissions ?? loadPermissions(root); }
  catch { return record('policy_unavailable', 'deny'); }
  if (!p || !p.perms || !Array.isArray(p.warnings) || p.warnings.length) return record('policy_unavailable', 'deny');
  const counts = { skills: skills.length, mcp: mcp.length };
  // These rule subjects are the capability names, not their contents. Generic
  // ALLOW rules never replace the separate explicit supervisor approval.
  for (const [type, names] of [['SupervisorSkill', skills], ['SupervisorMcp', mcp]]) {
    for (const name of names) if (evaluatePermission(p.perms, type, { name }) === 'deny') return record('rule_denied', 'deny', counts);
  }
  const selectionHash = createHash('sha256').update(JSON.stringify(current)).digest('hex');
  return record('explicit_approval', 'allow', counts, selectionHash);
}
