import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {execFileSync} from 'node:child_process';
import {createSdkActionPolicy} from '../src/capabilities/sdk-action-policy.js';
import {runSupervisedTask} from '../src/agent/supervised-run.js';
const a=(tool)=>({tool,action:{command:'SECRET_COMMAND'}});
test('per-run grants fail closed for unknown, mixed, malformed and ungranted actions',()=>{
 for(const bad of [null,['unknown'],['terminal','terminal'],['file-editor',1]]) assert.throws(()=>createSdkActionPolicy(bad));
 const p=createSdkActionPolicy(['file-editor']);
 assert.equal(p.evaluate([a('file_editor')]).outcome,'allow');assert.equal(p.evaluate([a('terminal')]).reason,'grant_missing');
 assert.equal(p.evaluate([a('file_editor'),a('terminal')]).outcome,'deny');assert.equal(p.evaluate([a('custom_tool')]).reason,'unsupported_action');
 assert.equal(p.evaluate([a('promote_staged_file')],'action').reason,'unsupported_action');assert.equal(p.evaluate([a('promote_staged_file')],'promotion').reason,'grant_missing');
 assert.equal(createSdkActionPolicy(['promotion']).evaluate([a('promote_staged_file')],'promotion').outcome,'allow');
 for(const bad of [[],null,[{tool:'file_editor'}]]) assert.equal(p.evaluate(bad).outcome,'deny');
 assert.doesNotMatch(JSON.stringify(p.evaluate([a('file_editor')])),/SECRET_COMMAND/);
});

test('SDK category gate denies before approval callback and allowed category still needs approval',async(t)=>{
 if(process.platform==='win32')return t.skip('POSIX fixture');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-action-policy-')),bin=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-action-bin-'));const git=(...args)=>execFileSync('git',args,{cwd:root,stdio:'ignore'});
 git('init','-q');git('config','user.name','Test');git('config','user.email','test@example.com');fs.writeFileSync(path.join(root,'base'),'base');git('add','.');git('commit','-qm','fixture');
 const python=path.join(bin,'python');fs.writeFileSync(python,`#!/usr/bin/env node\nconst fs=require('node:fs'),rl=require('node:readline').createInterface({input:process.stdin});let n=0;rl.on('line',s=>{if(n++===0)console.log(JSON.stringify({type:'approval',actions:[{tool:'file_editor',action:{file_text:'secret-content'}}]}));else{let a=JSON.parse(s);if(a.allow)fs.writeFileSync('result.txt','completed-task');process.stdout.write(JSON.stringify({type:'result',ok:a.allow,reason:a.allow?'done':'denied'})+'\\n',()=>process.exit(0));}});`,{mode:0o755});
 const original=process.env.OPENHANDS_SDK_PYTHON;process.env.OPENHANDS_SDK_PYTHON=python;
 const router={chat:async(m)=>({text:m[0].content.startsWith('Create a dependency')?JSON.stringify({tickets:[{id:'1',title:'Write',acceptance:'exists',depends_on:[]}]}):JSON.stringify({decision:'approve',reason:'present',evidence_quote:'completed-task'})})};
 try {
  let approvals=0;const decisions=[];const opts={root,task:'x',verifyCmd:'node -e "require(\'fs\').accessSync(\'result.txt\')"',router,workerMode:'sdk-local',retries:0,onPolicyDecision:d=>decisions.push(d),approveAction:async()=>{approvals++;return true;}};
  let r=await runSupervisedTask({...opts,sdkActionGrants:[]});assert.equal(r.complete,false);assert.equal(approvals,0);assert.equal(fs.existsSync(path.join(root,'result.txt')),false);assert.equal(decisions[0].reason,'grant_missing');
  r=await runSupervisedTask({...opts,sdkActionGrants:['file-editor'],approveAction:async()=>{approvals++;return false;}});assert.equal(r.complete,false);assert.equal(approvals,1);assert.equal(fs.existsSync(path.join(root,'result.txt')),false);
  r=await runSupervisedTask({...opts,sdkActionGrants:['file-editor']});assert.equal(r.complete,true);assert.equal(approvals,2);assert.equal(fs.readFileSync(path.join(root,'result.txt'),'utf8'),'completed-task');
  assert.doesNotMatch(JSON.stringify(decisions),/secret-content/);
 }finally{if(original===undefined)delete process.env.OPENHANDS_SDK_PYTHON;else process.env.OPENHANDS_SDK_PYTHON=original;fs.rmSync(root,{recursive:true,force:true});fs.rmSync(bin,{recursive:true,force:true});}
});

test('strict SDK policy rejects incompatible worker and selected extensions before work starts',async()=>{
 const base={task:'x',verifyCmd:'test',router:{},sdkActionGrants:[]};
 await assert.rejects(runSupervisedTask({...base,workerMode:'legacy'}),/require an SDK/);
 await assert.rejects(runSupervisedTask({...base,workerMode:'sdk-local',capabilities:{}}),/cannot govern/);
 await assert.rejects(runSupervisedTask({...base,workerMode:'sdk-local',sdkActionGrants:['bogus']}),/invalid SDK action grants/);
});
