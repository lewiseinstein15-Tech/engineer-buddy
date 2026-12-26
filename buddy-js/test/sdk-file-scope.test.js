import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {execFileSync} from 'node:child_process';
import {createSdkFileScope} from '../src/capabilities/sdk-file-scope.js';import {runSupervisedTask} from '../src/agent/supervised-run.js';
const action=(p,command='create')=>[{tool:'file_editor',action:{command,path:p}}];
test('exact file scopes deny traversal, protected files, symlinks, hardlinks and unsupported actions',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-file-scope-'));try{
  fs.mkdirSync(path.join(root,'src'));fs.writeFileSync(path.join(root,'src','a.js'),'a');fs.writeFileSync(path.join(root,'base'),'base');
  const config={root,workerMode:'sdk-local',paths:['src/a.js','src/new.js'],grants:['file-editor','promotion']};const policy=createSdkFileScope(config);
  assert.equal(policy.evaluate(action('src/a.js','view'),'action'),true);assert.equal(policy.evaluate(action(path.join(root,'src/new.js')),'action'),true);
  assert.equal(policy.evaluate(action('src/other.js'),'action'),false);assert.equal(policy.evaluate(action('src/../src/a.js'),'action'),false);
  assert.equal(policy.evaluate(action(path.join(root,'src')+'/../src/a.js'),'action'),false);assert.equal(policy.evaluate(action('/etc/passwd'),'action'),false);
  assert.equal(policy.evaluate(action('src/a.js','unknown-command'),'action'),false);assert.equal(policy.evaluate([{tool:'terminal',action:{command:'ls'}}],'action'),false);
  assert.equal(policy.evaluate([{tool:'promote_staged_file',action:{path:'src/a.js'}}],'promotion'),true);
  fs.rmSync(path.join(root,'src','a.js'));fs.symlinkSync(path.join(root,'base'),path.join(root,'src','a.js'));assert.equal(policy.evaluate(action('src/a.js'),'action'),false);
  fs.rmSync(path.join(root,'src','a.js'));fs.linkSync(path.join(root,'base'),path.join(root,'src','a.js'));assert.equal(policy.evaluate(action('src/a.js'),'action'),false);
  for (const value of [['.env'],['../bad'],['.git/config'],['src/a.js','src/a.js'],[]]) assert.throws(()=>createSdkFileScope({...config,paths:value}));
  assert.throws(()=>createSdkFileScope({...config,grants:['file-editor','terminal']}));
  const isolated=createSdkFileScope({...config,workerMode:'sdk-isolated'});assert.equal(isolated.evaluate(action('/workspace/src/new.js'),'action'),true);assert.equal(isolated.evaluate(action('/workspace2/src/new.js'),'action'),false);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('file scope denies before prompt, and an in-scope action still requires approval',async(t)=>{
 if(process.platform==='win32')return t.skip('POSIX fixture');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-file-run-')),bin=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-file-bin-'));const git=(...args)=>execFileSync('git',args,{cwd:root,stdio:'ignore'});
 git('init','-q');git('config','user.name','Test');git('config','user.email','test@example.com');fs.writeFileSync(path.join(root,'base'),'base');git('add','.');git('commit','-qm','fixture');
 const python=path.join(bin,'python');fs.writeFileSync(python,`#!/usr/bin/env node\nconst fs=require('node:fs'),rl=require('node:readline').createInterface({input:process.stdin});let n=0;rl.on('line',s=>{if(n++===0)console.log(JSON.stringify({type:'approval',actions:[{tool:'file_editor',action:{command:'create',path:'result.txt',file_text:'secret-data'}}]}));else{let a=JSON.parse(s);if(a.allow)fs.writeFileSync('result.txt','completed-task');process.stdout.write(JSON.stringify({type:'result',ok:a.allow,reason:a.allow?'done':'denied'})+'\\n',()=>process.exit(0));}});`,{mode:0o755});
 const previous=process.env.OPENHANDS_SDK_PYTHON;process.env.OPENHANDS_SDK_PYTHON=python;
 const router={chat:async(m)=>({text:m[0].content.startsWith('Create a dependency')?JSON.stringify({tickets:[{id:'1',title:'Write',acceptance:'exists',depends_on:[]}]}):JSON.stringify({decision:'approve',reason:'present',evidence_quote:'completed-task'})})};
 try{let approvals=0;const decisions=[];const options={root,task:'x',verifyCmd:'node -e "require(\'fs\').accessSync(\'result.txt\')"',router,workerMode:'sdk-local',retries:0,capturePolicyDecisions:true,sdkActionGrants:['file-editor'],onPolicyDecision:d=>decisions.push(d),approveAction:async()=>{approvals++;return true;}};
  const denied=await runSupervisedTask({...options,sdkFilePaths:['other.txt']});assert.equal(denied.complete,false);assert.equal(approvals,0);assert.equal(fs.existsSync(path.join(root,'result.txt')),false);
  assert.ok(decisions.some(d=>d.reason==='scope_mismatch'));assert.ok(denied.policyDecisions.records.some(d=>d.reason==='scope_mismatch'));assert.equal(denied.policyDecisions.dropped,0);const accepted=await runSupervisedTask({...options,sdkFilePaths:['result.txt']});assert.equal(accepted.complete,true);assert.equal(approvals,1);assert.equal(fs.readFileSync(path.join(root,'result.txt'),'utf8'),'completed-task');
  assert.doesNotMatch(JSON.stringify(decisions),/secret-data|result\.txt/);
 }finally{if(previous===undefined)delete process.env.OPENHANDS_SDK_PYTHON;else process.env.OPENHANDS_SDK_PYTHON=previous;fs.rmSync(root,{recursive:true,force:true});fs.rmSync(bin,{recursive:true,force:true});}
});
