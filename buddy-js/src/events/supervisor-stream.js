// In-memory supervisor event envelope v1. This is an observation stream, not
// an authorization channel, durable log, provider reasoning or audit proof.
import { randomUUID } from 'node:crypto';

export const SUPERVISOR_EVENT_SCHEMA_VERSION = 1;
const TOKEN = /^[A-Za-z0-9_.-]{1,64}$/;
const safeToken = (value) => typeof value === 'string' && TOKEN.test(value) ? value : null;
const safeId = (value) => safeToken(value);
const int = (value, min = 0, max = 1000000) => Number.isInteger(value) && value >= min && value <= max ? value : null;

export function createSupervisorEventStream({ onEvent, runId = randomUUID() } = {}) {
  if (typeof onEvent !== 'function') throw new TypeError('normalized event handler required');
  if (!safeId(runId)) throw new TypeError('invalid event run id');
  let seq = 0, started = false, terminal = false, activeTicket = null, reviewTicket = null, finalReviewStarted = false;
  function emit(type, payload = {}) {
    if (terminal) return;
    const event = Object.freeze({ schemaVersion: SUPERVISOR_EVENT_SCHEMA_VERSION, eventId: randomUUID(), runId, sequence: ++seq, timestamp: new Date().toISOString(), source: 'supervisor', type, privacy: 'metadata-only', payload: Object.freeze(payload) });
    try { const pending = onEvent(event); if (pending && typeof pending.then === 'function') Promise.resolve(pending).catch(() => {}); } catch {}
  }
  return {
    start() { if (started) return; started = true; emit('run.started'); },
    publish(ev) {
      if (!started || terminal || !ev || typeof ev !== 'object') return;
      const ticketId = safeId(ev.id);
      switch (ev.type) {
        case 'planning': emit('status.updated', { stage: 'planning' }); break;
        case 'planReady': {
          const ids = Array.isArray(ev.tickets) ? ev.tickets.slice(0, 6).map(t => safeId(t?.id)).filter(Boolean) : [];
          emit('plan.ready', { ticketIds: Object.freeze(ids) }); break;
        }
        case 'assigned': activeTicket = ticketId; reviewTicket = null; emit('step.started', { ticketId, attempt: int(ev.attempt, 1) }); break;
        case 'workerEvent': emit('worker.activity', { ticketId: activeTicket, kind: safeToken(ev.kind), tool: safeToken(ev.tool) }); break;
        case 'approvalRequired': emit('approval.required', { ticketId: activeTicket, actionCount: int(ev.actionCount, 1, 10), phase: ev.phase === 'promotion' ? 'promotion' : 'action' }); break;
        case 'approvalResolved': emit('approval.resolved', { ticketId: activeTicket, outcome: ['approved', 'denied', 'cancelled', 'unavailable'].includes(ev.outcome) ? ev.outcome : 'unavailable', phase: ev.phase === 'promotion' ? 'promotion' : 'action' }); break;
        case 'verifying': emit('check.started', { ticketId, phase: 'verification' }); break;
        case 'verified': emit('check.completed', { ticketId, phase: 'verification', ok: ev.ok === true, exitCode: Number.isInteger(ev.exitCode) && ev.exitCode >= 0 && ev.exitCode <= 255 ? ev.exitCode : null }); break;
        case 'reviewing': if (ticketId === 'final') finalReviewStarted = true; else reviewTicket = ticketId; emit('check.started', { ticketId, phase: 'review' }); break;
        case 'approved':
        case 'retry':
        case 'blocked':
          if (ticketId !== null && reviewTicket === ticketId) emit('check.completed', { ticketId, phase: 'review', ok: ev.type === 'approved' });
          emit(ev.type === 'approved' ? 'step.completed' : ev.type === 'retry' ? 'step.retrying' : 'step.blocked', { ticketId });
          activeTicket = null; reviewTicket = null; break;
        case 'finalApproved': emit('check.completed', { ticketId: 'final', phase: 'review', ok: true }); break;
        case 'finalBlocked': if (finalReviewStarted) emit('check.completed', { ticketId: 'final', phase: 'review', ok: false }); else emit('status.updated', { stage: 'final_blocked' }); break;
        default: break; // Unknown categories are not silently represented as known events.
      }
    },
    finish(outcome) {
      if (!started || terminal) return;
      if (!['completed', 'incomplete', 'cancelled', 'error'].includes(outcome)) throw new TypeError('invalid run outcome');
      emit(outcome === 'completed' ? 'run.completed' : outcome === 'cancelled' ? 'run.cancelled' : 'run.failed', { outcome });
      terminal = true;
    },
  };
}
