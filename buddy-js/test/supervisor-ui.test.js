import { test } from 'node:test';
import assert from 'node:assert/strict';
import { supervisorHeader, renderSupervisorEvent, renderSupervisorStreamEvent, supervisorResult, safeText } from '../src/terminal/supervisor-ui.js';
import { runVerifyAsync } from '../src/agent/supervised-run.js';
import { supervise } from '../src/agent/supervisor.js';

test('supervisor UI displays opt-in warning, tickets, progress and outcome without terminal injection', () => {
  assert.match(supervisorHeader('build', 'npm test'), /AUTO-APPROVES ALL ACTIONS/);
  assert.match(renderSupervisorEvent({ type: 'planReady', tickets: [{ id: '1', title: 'Create page', depends_on: [] }] }), /Create page/);
  assert.match(renderSupervisorEvent({ type: 'workerEvent', kind: 'ActionEvent', tool: 'file_editor' }), /File editor: action/);
  assert.match(renderSupervisorEvent({ type: 'verified', ok: false, exitCode: 1, id: '1' }), /failed/);
  assert.match(renderSupervisorEvent({ type: 'blocked', id: '1', reason: 'bad\x1b[2J' }), /Blocked/);
  assert.doesNotMatch(safeText('x\x1b[2J'), /\x1b/);
  assert.match(supervisorResult({ complete: false, tickets: [{ status: 'blocked' }] }), /INCOMPLETE/);
});

test('verification is asynchronous, emits output result, and is abortable', async () => {
  const pass = await runVerifyAsync(process.cwd(), 'node -e "console.log(123)"', { timeoutMs: 5000 });
  assert.equal(pass.ok, true); assert.match(pass.tail, /123/);
  const controller = new AbortController();
  const work = runVerifyAsync(process.cwd(), 'node -e "setTimeout(()=>{},10000)"', { timeoutMs: 5000, signal: controller.signal });
  setTimeout(() => controller.abort(), 100);
  const stopped = await work; assert.equal(stopped.ok, false); assert.equal(stopped.aborted, true);
});

test('progress arrives before worker finishes and no review runs on abort', async () => {
  const events = [], aborter = new AbortController(); let release, reviewed = false;
  const gate = new Promise((r) => { release = r; });
  const p = supervise({ task: 'x', signal: aborter.signal, plan: async () => [{ id: 'a', title: 'work', acceptance: 'done', depends_on: [], status: 'pending', attempts: 0 }], work: async () => { await gate; return { ok: true }; }, verify: async () => ({ ok: true }), evidence: async () => ({}), review: async () => { reviewed = true; }, onEvent: (e) => events.push(e.type) });
  await new Promise((r) => setImmediate(r)); assert.deepEqual(events.slice(0, 3), ['planning', 'planReady', 'assigned']);
  aborter.abort(); release(); const result = await p;
  assert.equal(result.complete, false); assert.equal(result.aborted, true); assert.equal(reviewed, false);
});

test('result lists every ticket, real check outcomes, blockers and missing final checks', () => {
  const text = supervisorResult({ complete: false, aborted: false, tickets: [
    { id: '1', title: 'Implement addition', status: 'approved', attempts: 1, verification: { ok: true, exitCode: 0 } },
    { id: '2', title: 'Add documentation', status: 'blocked', attempts: 2, verification: { ok: false, exitCode: 1 }, reason: 'AssertionError:\nexpected 5\nactual 0' },
    { id: '3', title: 'Final task', status: 'pending', attempts: 0 },
  ], finalReview: null, finalVerification: null }, { columns: 50 });
  assert.match(text, /1 of 3 tickets approved/);
  assert.match(text, /APPROVED.*last check passed/);
  assert.match(text, /BLOCKED.*last check failed/);
  assert.match(text, /AssertionError:\n\s+expected 5\n\s+actual 0/);
  assert.match(text, /NOT STARTED.*not verified/);
  assert.match(text, /Final verification not run/); assert.match(text, /Final review not run/);
});

test('final result does not treat ticket approval as final verification', () => {
  const text = supervisorResult({ complete: false, tickets: [{ id: '1', title: 'Work', status: 'approved', attempts: 1 }], finalVerification: { ok: false, exitCode: 1 }, finalReview: { decision: 'reject', reason: 'missing required tests' } });
  assert.match(text, /INCOMPLETE/); assert.match(text, /Verification failed/); assert.match(text, /missing required tests/);
});


test('typed approval outcomes supplement original progress without claiming execution', () => {
  const event = (outcome, phase = 'action') => ({ schemaVersion: 1, type: 'approval.resolved', payload: { outcome, phase } });
  assert.match(renderSupervisorStreamEvent(event('approved')), /Action permission granted.*execution not yet confirmed/);
  assert.match(renderSupervisorStreamEvent(event('denied','promotion')), /Promotion permission denied/);
  assert.match(renderSupervisorStreamEvent(event('cancelled')), /cancelled/);
  assert.match(renderSupervisorStreamEvent(event('unavailable')), /could not be resolved/);
  assert.equal(renderSupervisorStreamEvent(event('unknown')), '');
  assert.equal(renderSupervisorStreamEvent({ schemaVersion: 1, type: 'approval.required', payload: {} }), '');
  assert.equal(renderSupervisorStreamEvent({ schemaVersion: 2, type: 'approval.resolved', payload: { outcome: 'approved' } }), '');
});
