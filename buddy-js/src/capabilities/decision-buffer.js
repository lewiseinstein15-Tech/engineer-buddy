// Bounded in-memory policy summary, not a durable or complete audit trail.
const POLICIES = new Set(['supervisor-selected-capabilities','supervisor-sdk-action-category','supervisor-sdk-file-scope','supervisor-disclosure-budget']);
const REASONS = new Set(['unsupported_worker','approval_required','invalid_selection','unavailable_or_incompatible','selection_changed','policy_unavailable','rule_denied','explicit_approval','grant_present','invalid_request','unsupported_action','grant_missing','scope_match','scope_mismatch','invalid_disclosure','call_budget_exhausted','byte_budget_exhausted','within_disclosure_budget']);
export function createPolicyDecisionBuffer({ maxEntries = 100 } = {}) {
  if (!Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > 1000) throw new RangeError('invalid policy buffer size');
  const records=[];let dropped=0, rejected=0, sequence=0;
  return Object.freeze({
    record(decision) {
      if (!decision || !POLICIES.has(decision.policy) || !REASONS.has(decision.reason) || !['allow','deny'].includes(decision.outcome)) { rejected++; return false; }
      const item={ sequence:++sequence, policy:decision.policy, outcome:decision.outcome, reason:decision.reason };
      if (['action','promotion'].includes(decision.phase)) item.phase=decision.phase;
      if (Number.isInteger(decision.calls) && decision.calls>=0 && decision.calls<=100) item.calls=decision.calls;
      if (Number.isInteger(decision.bytes) && decision.bytes>=0 && decision.bytes<=16*1024*1024) item.bytes=decision.bytes;
      if (Number.isInteger(decision.actionCount) && decision.actionCount>=0 && decision.actionCount<=10) item.actionCount=decision.actionCount;
      if (decision.counts && Number.isInteger(decision.counts.skills) && decision.counts.skills>=0 && decision.counts.skills<=5 && Number.isInteger(decision.counts.mcp) && decision.counts.mcp>=0 && decision.counts.mcp<=3) item.counts={skills:decision.counts.skills,mcp:decision.counts.mcp};
      if (records.length===maxEntries) {records.shift();dropped++;}
      records.push(item); return true;
    },
    snapshot() {return {schemaVersion:1,records:structuredClone(records),dropped,rejected};},
  });
}
