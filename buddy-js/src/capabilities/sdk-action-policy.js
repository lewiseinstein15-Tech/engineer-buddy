// Optional per-run category gate for SDK confirmation requests. This is NOT
// path, command, data, provider, network or process isolation.
import { randomUUID } from 'node:crypto';
const KNOWN = new Set(['file-editor', 'terminal', 'promotion']);
const TOOL_GRANTS = new Map([['file_editor','file-editor'], ['terminal','terminal']]);
export function createSdkActionPolicy(grants) {
  if (!Array.isArray(grants) || grants.length > KNOWN.size || grants.some(g => typeof g !== 'string' || !KNOWN.has(g)) || new Set(grants).size !== grants.length) throw new TypeError('invalid SDK action grants');
  const allowed = new Set(grants);
  return Object.freeze({
    evaluate(actions, phase = 'action') {
      let reason = 'grant_present', outcome = 'allow';
      if (!Array.isArray(actions) || !actions.length || actions.length > 10 || !['action','promotion'].includes(phase)) { outcome = 'deny'; reason = 'invalid_request'; }
      else for (const action of actions) {
        if (!action || typeof action !== 'object' || Array.isArray(action) || typeof action.tool !== 'string' || !action.action || typeof action.action !== 'object' || Array.isArray(action.action)) { outcome = 'deny'; reason = 'invalid_request'; break; }
        const required = phase === 'promotion' && actions.length === 1 && action.tool === 'promote_staged_file' ? 'promotion' : phase === 'action' ? TOOL_GRANTS.get(action.tool) : null;
        if (!required) { outcome = 'deny'; reason = 'unsupported_action'; break; }
        if (!allowed.has(required)) { outcome = 'deny'; reason = 'grant_missing'; break; }
      }
      return Object.freeze({ schemaVersion: 1, decisionId: randomUUID(), timestamp: new Date().toISOString(), policy: 'supervisor-sdk-action-category', outcome, reason, phase, actionCount: Array.isArray(actions) && actions.length <= 10 ? actions.length : null });
    },
  });
}
