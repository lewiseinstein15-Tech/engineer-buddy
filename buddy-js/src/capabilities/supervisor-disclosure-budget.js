// Optional in-process budget for planner/reviewer router inputs only. It does
// not control SDK workers, verification commands or network access.
import { randomUUID } from 'node:crypto';
const MAX_CALLS=100, MAX_BYTES=16*1024*1024;
export function budgetSupervisorDisclosure(router, { maxCalls = null, maxBytes = null, onDecision = () => {} } = {}) {
  if (!router || typeof router.chat !== 'function') throw new TypeError('supervisor router required');
  if (maxCalls === null && maxBytes === null) throw new TypeError('at least one disclosure budget is required');
  if (maxCalls !== null && (!Number.isInteger(maxCalls) || maxCalls < 0 || maxCalls > MAX_CALLS)) throw new RangeError('invalid supervisor call budget');
  if (maxBytes !== null && (!Number.isInteger(maxBytes) || maxBytes < 0 || maxBytes > MAX_BYTES)) throw new RangeError('invalid supervisor byte budget');
  let calls=0, bytes=0;
  function emit(outcome,reason) {
    const record=Object.freeze({schemaVersion:1,decisionId:randomUUID(),timestamp:new Date().toISOString(),policy:'supervisor-disclosure-budget',outcome,reason,calls,bytes});
    try { const pending=onDecision(record);if(pending&&typeof pending.then==='function')Promise.resolve(pending).catch(()=>{}); } catch {}
  }
  return Object.freeze({
    async chat(messages, options) {
      let raw, copy;
      try { raw=JSON.stringify(messages);if(typeof raw!=='string')throw new Error();copy=JSON.parse(raw); }
      catch { emit('deny','invalid_disclosure');throw new Error('supervisor disclosure denied: invalid input'); }
      const size=Buffer.byteLength(raw,'utf8');
      if (maxCalls !== null && calls >= maxCalls) { emit('deny','call_budget_exhausted');throw new Error('supervisor disclosure denied: call budget exhausted'); }
      if (maxBytes !== null && bytes+size > maxBytes) { emit('deny','byte_budget_exhausted');throw new Error('supervisor disclosure denied: byte budget exhausted'); }
      calls++;bytes+=size;emit('allow','within_disclosure_budget');
      return router.chat(copy,options);
    },
    usage() {return Object.freeze({calls,bytes});},
  });
}
