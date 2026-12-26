import {test} from 'node:test';import assert from 'node:assert/strict';import {budgetSupervisorDisclosure} from '../src/capabilities/supervisor-disclosure-budget.js';import {createPolicyDecisionBuffer} from '../src/capabilities/decision-buffer.js';

test('call and aggregate byte budgets deny before disclosure and count failed requests',async()=>{
 const calls=[],decisions=[];const router={chat:async m=>{calls.push(m);if(calls.length===1)throw new Error('provider failed');return {text:'ok'};}};
 const messages=[{role:'user',content:'private'}];const size=Buffer.byteLength(JSON.stringify(messages));
 const guarded=budgetSupervisorDisclosure(router,{maxCalls:2,maxBytes:size*2,onDecision:d=>decisions.push(d)});
 await assert.rejects(guarded.chat(messages),/provider failed/);assert.deepEqual(guarded.usage(),{calls:1,bytes:size});
 assert.equal((await guarded.chat(messages)).text,'ok');await assert.rejects(guarded.chat(messages),/call budget exhausted/);
 assert.equal(calls.length,2);assert.deepEqual(decisions.map(d=>d.reason),['within_disclosure_budget','within_disclosure_budget','call_budget_exhausted']);assert.doesNotMatch(JSON.stringify(decisions),/private/);
});
test('byte boundary and zero-call policy fail closed without invoking router',async()=>{
 let sent=0;const router={chat:async()=>{sent++;}};const msg=[{role:'user',content:'é'}];const size=Buffer.byteLength(JSON.stringify(msg));
 const b=budgetSupervisorDisclosure(router,{maxBytes:size-1});await assert.rejects(b.chat(msg),/byte budget exhausted/);assert.equal(sent,0);
 const zero=budgetSupervisorDisclosure(router,{maxCalls:0});await assert.rejects(zero.chat(msg),/call budget exhausted/);assert.equal(sent,0);
 const cyclic=[];cyclic.push(cyclic);await assert.rejects(b.chat(cyclic),/invalid input/);assert.equal(sent,0);
});
test('preflight decisions cannot mutate serialized messages before provider invocation',async()=>{
 const input=[{role:'user',content:'original'}];let received;const b=budgetSupervisorDisclosure({chat:async m=>{received=m;return {text:'ok'};}},{maxCalls:1,onDecision:()=>{input[0].content='changed';}});
 await b.chat(input);assert.equal(received[0].content,'original');
});
test('invalid budgets reject and bounded summaries retain counts without content',async()=>{
 const router={chat:async()=>({text:'ok'})};for(const options of [{},{maxCalls:-1},{maxBytes:1.5},{maxCalls:101},{maxBytes:16777217}])assert.throws(()=>budgetSupervisorDisclosure(router,options));
 const buf=createPolicyDecisionBuffer();const g=budgetSupervisorDisclosure(router,{maxCalls:0,onDecision:d=>buf.record(d)});await assert.rejects(g.chat([{content:'secret'}]));const snapshot=buf.snapshot();assert.equal(snapshot.records[0].reason,'call_budget_exhausted');assert.doesNotMatch(JSON.stringify(snapshot),/secret/);
});

test('supervisor denies zero-call plan before contacting a provider or starting a worker',async()=>{
 const fs=await import('node:fs'),os=await import('node:os'),path=await import('node:path'),{execFileSync}=await import('node:child_process');const {runSupervisedTask}=await import('../src/agent/supervised-run.js');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-disclosure-'));const git=(...args)=>execFileSync('git',args,{cwd:root,stdio:'ignore'});let calls=0;const decisions=[];
 try{git('init','-q');git('config','user.name','Test');git('config','user.email','test@example.com');fs.writeFileSync(path.join(root,'base'),'base');git('add','.');git('commit','-qm','init');
 await assert.rejects(runSupervisedTask({root,task:'private task',verifyCmd:'test',workerMode:'legacy',router:{chat:async()=>{calls++;}},supervisorDisclosureBudget:{maxCalls:0},onPolicyDecision:d=>decisions.push(d)}),/call budget exhausted/);
 assert.equal(calls,0);assert.equal(decisions[0].outcome,'deny');assert.doesNotMatch(JSON.stringify(decisions),/private task/);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
