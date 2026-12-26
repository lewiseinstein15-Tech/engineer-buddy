import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {createChat} from '../src/agent/chat.js';
const harness={systemprompt:'',memory:'',toolGuidance:'',guardrails:''};
const script=(actions)=>({chat:async()=>({text:JSON.stringify(actions.shift()||{tool:'say',message:'done'}),model:'fixture',gateway:'fixture'})});
test('turn grants deny before previews, renderers and tool execution even with allow/yolo',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-grants-'));let invoked=0,previewed=0,rendered=0;const events=[];
 const tool={name:'danger',description:'fixture',risky:true,preview:()=>{previewed++;},render:()=>{rendered++;return 'x';},run:async()=>{invoked++;return 'ran';}};
 try{const chat=createChat({root,harness,tools:[tool],router:script([{tool:'danger',args:{secret:'x'}},{tool:'say',message:'done'}]),permissions:{deny:[],allow:['danger']},yolo:true,onEvent:e=>events.push(e)});
  const out=await chat.turn('test',{toolGrants:[]});assert.equal(out.said,'done');assert.equal(invoked,0);assert.equal(previewed,0);assert.equal(rendered,0);
  assert.equal(events.find(e=>e.type==='tool').denied,true);assert.match(events.find(e=>e.type==='tool').observation,/did not run/);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('an explicit tool grant does not bypass existing permission denial or approval',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-grants-'));let invoked=0,approved=0;
 const tool={name:'danger',description:'fixture',risky:true,run:async()=>{invoked++;return 'ran';}};
 try{
  let chat=createChat({root,harness,tools:[tool],permissions:{deny:['danger'],allow:[]},approval:async()=>{approved++;return 'yes';},router:script([{tool:'danger',args:{}},{tool:'say',message:'done'}])});
  await chat.turn('test',{toolGrants:['danger']});assert.equal(invoked,0);assert.equal(approved,0);
  chat=createChat({root,harness,tools:[tool],permissions:{deny:[],allow:[]},approval:async()=>{approved++;return 'no';},router:script([{tool:'danger',args:{}},{tool:'say',message:'done'}])});
  await chat.turn('test',{toolGrants:['danger']});assert.equal(invoked,0);assert.equal(approved,1);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('tool grant list is validated, snapshotted, and scoped to a single turn',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-grants-'));let invoked=0,modelCalls=0;const list=['read'];
 const tools=[{name:'read',description:'fixture',run:async()=>{invoked++;return 'ok';}},{name:'other',description:'fixture',run:async()=>{invoked++;return 'ok';}}];
 const responses=[{tool:'read',args:{}},{tool:'other',args:{}},{tool:'say',message:'done'},{tool:'other',args:{}},{tool:'say',message:'done'}];
 const router={chat:async()=>{modelCalls++;list.push('other');return {text:JSON.stringify(responses.shift()),model:'fixture',gateway:'fixture'};}};
 try{const chat=createChat({root,harness,tools,router});await assert.rejects(chat.turn('x',{toolGrants:['unknown']}),/invalid per-turn/);assert.equal(modelCalls,0);
  await chat.turn('x',{toolGrants:list});assert.equal(invoked,1);await chat.turn('x');assert.equal(invoked,2);
  const hooked=createChat({root,harness,tools,router,hooks:{size:0,run:async()=>{throw new Error('must not run');}}});await assert.rejects(hooked.turn('x',{toolGrants:[]}),/cannot govern hooks/);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
