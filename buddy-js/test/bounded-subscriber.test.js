import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBoundedSubscriber } from '../src/events/bounded-subscriber.js';
import { supervise } from '../src/agent/supervisor.js';

test('bounded subscriber delivers sequentially and explicitly reports overflow, retaining terminal event', async () => {
  let release; const gate = new Promise(r => { release = r; }); const seen = [];
  const sub = createBoundedSubscriber({ maxQueued: 2, onEvent: async e => { seen.push(e.type); if (e.type === 'first') await gate; } });
  assert.equal(sub.push({ type: 'first' }), true);
  assert.equal(sub.push({ type: 'second' }), true);
  assert.equal(sub.push({ type: 'third' }), true);
  assert.equal(sub.push({ type: 'overflow' }), false);
  assert.equal(sub.push({ type: 'run.completed' }), true);
  assert.equal(sub.push({ type: 'late' }), false);
  assert.deepEqual(sub.stats(), { queued: 2, inFlight: 1, delivered: 0, dropped: 2, errors: 0, closed: false, terminalSeen: true });
  const done = sub.close(); assert.equal(sub.push({ type: 'later' }), false); release(); await done;
  assert.deepEqual(seen, ['first', 'third', 'run.completed']);
  assert.deepEqual(sub.stats(), { queued: 0, inFlight: 0, delivered: 3, dropped: 2, errors: 0, closed: true, terminalSeen: true });
});

test('subscriber failures are counted and do not prevent later delivery', async () => {
  const seen=[]; const sub=createBoundedSubscriber({ onEvent: async e => { seen.push(e.type); if (e.type === 'bad') throw new Error('private'); } });
  sub.push({type:'bad'});sub.push({type:'good'});await Promise.all([sub.close(),sub.close()]);
  assert.deepEqual(seen,['bad','good']);assert.equal(sub.stats().errors,1);assert.equal(sub.stats().delivered,1);
});

test('bounds and callback are validated and empty close resolves', async () => {
  assert.throws(()=>createBoundedSubscriber({}),/handler/);
  for (const maxQueued of [0,1.5,10001,NaN]) assert.throws(()=>createBoundedSubscriber({onEvent:()=>{},maxQueued}),/maxQueued/);
  const sub=createBoundedSubscriber({onEvent:()=>{},maxQueued:1});await sub.close();assert.equal(sub.push({type:'x'}),false);
});

test('bounded subscriber can consume real typed supervisor events without affecting the run', async () => {
  const received=[];const sub=createBoundedSubscriber({maxQueued:100,onEvent:e=>received.push(e)});
  const result=await supervise({task:'x',plan:async()=>[{id:'1',title:'x',acceptance:'ok',depends_on:[],status:'pending',attempts:0}],
    work:async()=>({ok:true}),verify:async()=>({ok:true}),evidence:async()=>({}),review:async()=>({decision:'approve',reason:'ok'}),onStreamEvent:e=>sub.push(e)});
  await sub.close();assert.equal(result.complete,true);assert.equal(received[0].type,'run.started');assert.equal(received.at(-1).type,'run.completed');
  assert.equal(sub.stats().dropped,0);assert.deepEqual(received.map(e=>e.sequence),received.map((_,i)=>i+1));
});
