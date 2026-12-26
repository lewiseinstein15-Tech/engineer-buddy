import { test } from 'node:test'; import assert from 'node:assert/strict';
import { supervise } from '../src/agent/supervisor.js'; import { createSupervisorEventStream } from '../src/events/supervisor-stream.js';
function fixture(overrides={}) {
 return { task:'SECRET_TASK_CONTENT', plan:async()=>[{id:'1',title:'SECRET_TITLE',acceptance:'SECRET_ACCEPTANCE',depends_on:[],status:'pending',attempts:0}],
   work:async({onEvent})=>{onEvent({type:'workerEvent',kind:'ActionEvent',tool:'file_editor',raw:'SECRET_TOOL_OUTPUT'});return {ok:true};},
   verify:async()=>({ok:true,exitCode:0,tail:'SECRET_TEST_OUTPUT'}),evidence:async()=>({diff:'SECRET_DIFF'}),review:async()=>({decision:'approve',reason:'SECRET_REVIEW_REASON'}),...overrides };
}
test('typed supervisor events preserve legacy events and stream ordered metadata without content',async()=>{
 const typed=[],legacy=[];const result=await supervise(fixture({onEvent:e=>legacy.push(e),onStreamEvent:e=>typed.push(e)}));
 assert.equal(result.complete,true);assert.equal(legacy[0].type,'planning');assert.equal(typed[0].type,'run.started');assert.equal(typed.at(-1).type,'run.completed');
 assert.deepEqual(typed.map(x=>x.sequence),typed.map((_,i)=>i+1));assert.equal(new Set(typed.map(x=>x.eventId)).size,typed.length);assert.equal(new Set(typed.map(x=>x.runId)).size,1);
 assert.ok(typed.every(x=>x.schemaVersion===1&&x.privacy==='metadata-only'&&x.source==='supervisor'&&!Number.isNaN(Date.parse(x.timestamp))));
 assert.deepEqual(typed.find(x=>x.type==='worker.activity').payload,{ticketId:'1',kind:'ActionEvent',tool:'file_editor'});
 assert.doesNotMatch(JSON.stringify(typed),/SECRET_/); assert.ok(legacy.some(x=>x.type==='approved'&&x.reason==='SECRET_REVIEW_REASON'));
});
test('failed final verification does not fabricate a review event',async()=>{
 let n=0;const events=[];const r=await supervise(fixture({verify:async()=>({ok:++n===1,exitCode:n===1?0:1}),onStreamEvent:e=>events.push(e)}));
 assert.equal(r.complete,false);assert.equal(events.at(-1).type,'run.failed');assert.equal(events.at(-1).payload.outcome,'incomplete');
 assert.equal(events.some(e=>e.type==='check.started'&&e.payload.ticketId==='final'&&e.payload.phase==='review'),false);
 assert.equal(events.some(e=>e.type==='check.completed'&&e.payload.ticketId==='final'&&e.payload.phase==='review'),false);
});
test('cancelled and exceptional runs emit one honest terminal event',async()=>{
 const aborter=new AbortController();aborter.abort();let events=[];
 const cancelled=await supervise(fixture({signal:aborter.signal,onStreamEvent:e=>events.push(e)}));assert.equal(cancelled.aborted,true);assert.deepEqual(events.map(e=>e.type),['run.started','run.cancelled']);
 events=[];await assert.rejects(supervise(fixture({plan:async()=>{throw new Error('PRIVATE_FAILURE');},onStreamEvent:e=>events.push(e)})),/PRIVATE_FAILURE/);
 assert.equal(events.at(-1).type,'run.failed');assert.equal(events.at(-1).payload.outcome,'error');assert.doesNotMatch(JSON.stringify(events),/PRIVATE_FAILURE/);
});
test('malformed or unknown legacy events do not leak raw content or fabricate status',()=>{
 const events=[];const s=createSupervisorEventStream({onEvent:e=>events.push(e),runId:'run-1'});s.start();s.start();
 s.publish({type:'workerEvent',kind:'ActionEvent',tool:'not valid\u001bSECRET',raw:'SECRET_RAW'});s.publish({type:'unknown',reason:'SECRET_REASON'});s.finish('incomplete');s.finish('completed');s.publish({type:'planning'});
 assert.deepEqual(events.map(x=>x.type),['run.started','worker.activity','run.failed']);assert.equal(events[1].payload.tool,null);assert.doesNotMatch(JSON.stringify(events),/SECRET/);
});
test('broken synchronous and asynchronous subscribers do not alter execution',async()=>{
 let calls=0;const result=await supervise(fixture({onStreamEvent:()=>{calls++;if(calls===1)throw new Error('broken');return Promise.reject(new Error('async'));}}));
 assert.equal(result.complete,true);assert.ok(calls>1);await new Promise(r=>setImmediate(r));
});

test('shared supervisor runner emits typed events for an offline fixture worker', async (t) => {
 if (process.platform === 'win32') return t.skip('fixture requires POSIX executable');
 const { runSupervisedTask } = await import('../src/agent/supervised-run.js');
 const fs=await import('node:fs'), os=await import('node:os'), path=await import('node:path'), {execFileSync}=await import('node:child_process');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-stream-run-'));
 const git=(...a)=>execFileSync('git',a,{cwd:root,stdio:'ignore'}); git('init','-q');git('config','user.name','Test');git('config','user.email','test@example.com');
 fs.writeFileSync(path.join(root,'base.txt'),'base');git('add','.');git('commit','-qm','fixture');
 const bin=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-stream-bin-'));const worker=path.join(bin,'openhands');
 fs.writeFileSync(worker,'#!/usr/bin/env node\nrequire("node:fs").writeFileSync("result.txt","completed-task\\n"); console.log(JSON.stringify({kind:"ActionEvent",tool_name:"file_editor",secret:"NEVER_STREAM_ME"}));\n',{mode:0o755});
 const original=process.env.PATH; process.env.PATH=bin+path.delimiter+original;
 const router={chat:async(messages)=>({text:messages[0].content.startsWith('Create a dependency') ? JSON.stringify({tickets:[{id:'1',title:'Write result',acceptance:'result exists',depends_on:[]}]}) : JSON.stringify({decision:'approve',reason:'result content is present',evidence_quote:'completed-task'})})};
 const typed=[], legacy=[];
 try {
  const result=await runSupervisedTask({root,task:'Write result',verifyCmd:'node -e "require(\'fs\').accessSync(\'result.txt\')"',router,workerMode:'legacy',onEvent:e=>legacy.push(e),onStreamEvent:e=>typed.push(e),workerTimeoutMs:5000,verifyTimeoutMs:5000});
  assert.equal(result.complete,true,JSON.stringify(result));assert.equal(typed.at(-1).type,'run.completed');assert.ok(typed.some(e=>e.type==='worker.activity'));assert.ok(legacy.some(e=>e.type==='assigned'));assert.doesNotMatch(JSON.stringify(typed),/NEVER_STREAM_ME|completed-task/);
 } finally {process.env.PATH=original;fs.rmSync(root,{recursive:true,force:true});fs.rmSync(bin,{recursive:true,force:true});}
});

test('SDK approval lifecycle is typed without changing legacy events or exposing actions', async (t) => {
 if (process.platform === 'win32') return t.skip('fixture requires POSIX executable');
 const {runSupervisedTask}=await import('../src/agent/supervised-run.js');
 const fs=await import('node:fs'),os=await import('node:os'),path=await import('node:path'),{execFileSync}=await import('node:child_process');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-sdk-events-'));
 const python=path.join(dir,'python'); fs.writeFileSync(python,`#!/usr/bin/env node\nconst fs=require('node:fs'),rl=require('node:readline').createInterface({input:process.stdin});let n=0;rl.on('line',s=>{if(n++===0){console.log(JSON.stringify({type:'approval',actions:[{tool:'file_editor',action:{content:'PRIVATE_APPROVAL_CONTENT'}}]}));}else{const a=JSON.parse(s);if(a.allow)fs.writeFileSync('result.txt','completed-task');process.stdout.write(JSON.stringify({type:'result',ok:a.allow,reason:a.allow?'done':'denied'})+'\\n',()=>process.exit(0));}});`,{mode:0o755});
 const root=path.join(dir,'repo');fs.mkdirSync(root);const git=(...a)=>execFileSync('git',a,{cwd:root,stdio:'ignore'});git('init','-q');git('config','user.name','Test');git('config','user.email','test@example.com');fs.writeFileSync(path.join(root,'base.txt'),'base');git('add','.');git('commit','-qm','fixture');
 const original=process.env.OPENHANDS_SDK_PYTHON;process.env.OPENHANDS_SDK_PYTHON=python;
 const router={chat:async(messages)=>({text:messages[0].content.startsWith('Create a dependency')?JSON.stringify({tickets:[{id:'1',title:'Write result',acceptance:'exists',depends_on:[]}]}):JSON.stringify({decision:'approve',reason:'present',evidence_quote:'completed-task'})})};
 const typed=[],legacy=[];
 try {
  const r=await runSupervisedTask({root,task:'x',verifyCmd:'node -e "require(\'fs\').accessSync(\'result.txt\')"',router,workerMode:'sdk-local',approveAction:async()=>true,onEvent:e=>legacy.push(e),onStreamEvent:e=>typed.push(e),workerTimeoutMs:5000,verifyTimeoutMs:5000});
  assert.equal(r.complete,true,JSON.stringify(r));const requested=typed.find(e=>e.type==='approval.required'),resolved=typed.find(e=>e.type==='approval.resolved');
  assert.deepEqual(requested.payload,{ticketId:'1',actionCount:1,phase:'action'});assert.deepEqual(resolved.payload,{ticketId:'1',outcome:'approved',phase:'action'});
  assert.ok(requested.sequence<resolved.sequence);assert.equal(legacy.some(e=>e.type==='approvalRequired'||e.type==='approvalResolved'),false);assert.doesNotMatch(JSON.stringify(typed),/PRIVATE_APPROVAL_CONTENT/);
  fs.rmSync(path.join(root,'result.txt')); const denied=[];
  const rejected=await runSupervisedTask({root,task:'x',verifyCmd:'node -e "process.exit(0)"',router,workerMode:'sdk-local',retries:0,approveAction:async()=>false,onStreamEvent:e=>denied.push(e),workerTimeoutMs:5000,verifyTimeoutMs:5000});
  assert.equal(rejected.complete,false);assert.equal(fs.existsSync(path.join(root,'result.txt')),false);
  assert.equal(denied.find(e=>e.type==='approval.resolved').payload.outcome,'denied');

 } finally {if(original===undefined)delete process.env.OPENHANDS_SDK_PYTHON;else process.env.OPENHANDS_SDK_PYTHON=original;fs.rmSync(dir,{recursive:true,force:true});}
});

test('ticket review completion follows actual review and does not invent a failed check', async () => {
 const events=[]; let attempt=0;
 const result=await supervise(fixture({retries:1,verify:async()=>({ok:true}),review:async({ticket})=>{
  if(ticket.id==='final') return {decision:'approve',reason:'ok'};
  return ++attempt===1?{decision:'reject',reason:'needs work'}:{decision:'approve',reason:'ok'};
 },onStreamEvent:e=>events.push(e)}));
 assert.equal(result.complete,true);
 const review=events.filter(e=>e.type==='check.completed'&&e.payload.phase==='review');
 assert.deepEqual(review.map(e=>[e.payload.ticketId,e.payload.ok]),[['1',false],['1',true],['final',true]]);
 for(const event of review.filter(e=>e.payload.ticketId==='1')) assert.match(events[events.indexOf(event)+1].type,/^step\.(retrying|completed)$/);
 const noReview=[];
 await supervise(fixture({retries:0,verify:async()=>({ok:false}),onStreamEvent:e=>noReview.push(e)}));
 assert.equal(noReview.some(e=>e.type==='check.completed'&&e.payload.phase==='review'),false);
});

test('interrupted ticket review is not represented as a completed check', async () => {
 const events=[],controller=new AbortController();
 const result=await supervise(fixture({signal:controller.signal,review:async()=>{controller.abort();return {decision:'approve',reason:'ok'};},onStreamEvent:e=>events.push(e)}));
 assert.equal(result.aborted,true); assert.ok(events.some(e=>e.type==='check.started'&&e.payload.phase==='review'));
 assert.equal(events.some(e=>e.type==='check.completed'&&e.payload.phase==='review'),false);
 assert.equal(events.at(-1).type,'run.cancelled');
});

test('interrupted final review does not falsely report a completed review', async () => {
 const events=[],legacy=[],controller=new AbortController();
 const result=await supervise(fixture({signal:controller.signal,review:async({ticket})=>{if(ticket.id==='final')controller.abort();return {decision:'approve',reason:'ok'};},onEvent:e=>legacy.push(e),onStreamEvent:e=>events.push(e)}));
 assert.equal(result.aborted,true);assert.ok(legacy.some(e=>e.type==='finalBlocked'));
 assert.ok(events.some(e=>e.type==='check.started'&&e.payload.ticketId==='final'&&e.payload.phase==='review'));
 assert.equal(events.some(e=>e.type==='check.completed'&&e.payload.ticketId==='final'&&e.payload.phase==='review'),false);
 assert.equal(events.at(-1).type,'run.cancelled');
});
