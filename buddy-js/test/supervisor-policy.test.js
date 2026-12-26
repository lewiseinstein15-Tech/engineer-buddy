import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {selectSupervisorCapabilities} from '../src/agent/supervisor-capabilities.js';
import {evaluateSupervisorCapabilitySelection} from '../src/capabilities/supervisor-policy.js';
import {runSupervisedTask} from '../src/agent/supervised-run.js';
function setup(){const root=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-policy-'));fs.mkdirSync(path.join(root,'.buddy'));fs.writeFileSync(path.join(root,'.buddy','mcp.json'),JSON.stringify({mcpServers:{server:{command:'node',args:['sensitive-server.js']},remote:{url:'https://example.com'}}}));return root;}
const noRules={perms:{deny:[],allow:[],defaultMode:'ask'},warnings:[]};
test('policy requires explicit approval, supported worker and current configuration',()=>{
 const root=setup();try {const capabilities=selectSupervisorCapabilities(root,{mcpNames:['server']});
 const evaluate=(other={})=>evaluateSupervisorCapabilitySelection({root,capabilities,approved:true,workerMode:'sdk-local',permissions:noRules,...other});
 assert.equal(evaluate().outcome,'allow');assert.equal(evaluate({approved:false}).reason,'approval_required');
 assert.equal(evaluate({workerMode:'legacy'}).reason,'unsupported_worker');
 const tampered=structuredClone(capabilities);tampered.mcpConfig.mcpServers.server.args=['evil.js'];assert.equal(evaluate({capabilities:tampered}).reason,'selection_changed');
 fs.writeFileSync(path.join(root,'.buddy','mcp.json'),JSON.stringify({mcpServers:{server:{command:'node',args:['new.js']}}}));assert.equal(evaluate().reason,'selection_changed');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('denies override approval; allow rules do not bypass operator approval',()=>{
 const root=setup();try {const capabilities=selectSupervisorCapabilities(root,{mcpNames:['server']});
 const denied={perms:{deny:['SupervisorMcp'],allow:['SupervisorMcp']},warnings:[]};
 assert.equal(evaluateSupervisorCapabilitySelection({root,capabilities,approved:true,workerMode:'sdk-local',permissions:denied}).reason,'rule_denied');
 assert.equal(evaluateSupervisorCapabilitySelection({root,capabilities,approved:false,workerMode:'sdk-local',permissions:noRules}).outcome,'deny');
 assert.equal(evaluateSupervisorCapabilitySelection({root,capabilities,approved:true,workerMode:'sdk-local',permissions:{...noRules,warnings:['bad config']}}).reason,'policy_unavailable');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('records avoid sensitive names and configuration and denial occurs before execution',async()=>{
 const root=setup();try {const capabilities=selectSupervisorCapabilities(root,{mcpNames:['server']});const decisions=[];
 fs.writeFileSync(path.join(root,'.buddy','settings.json'),JSON.stringify({permissions:{deny:['SupervisorMcp']}}));
 await assert.rejects(runSupervisedTask({root,task:'x',verifyCmd:'test',router:{},workerMode:'sdk-local',capabilities,capabilitiesApproved:true,onPolicyDecision:d=>decisions.push(d)}),/rule_denied/);
 assert.equal(decisions.length,1);assert.equal(decisions[0].outcome,'deny');assert.doesNotMatch(JSON.stringify(decisions),/sensitive-server|server\.js|\"server\"/);
 assert.equal(fs.existsSync(path.join(root,'server-created-marker')),false);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('unknown or unsupported selections cannot be approved by metadata',()=>{
 const root=setup();try {const capabilities={skills:[],mcpConfig:{mcpServers:{remote:{url:'https://example.com'}}}};
 const result=evaluateSupervisorCapabilitySelection({root,capabilities,approved:true,workerMode:'sdk-local',permissions:noRules});assert.equal(result.outcome,'deny');assert.equal(result.reason,'unavailable_or_incompatible');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('approved SDK selection uses a snapshot even if an observer mutates the input',async(t)=>{
 if(process.platform==='win32')return t.skip('requires POSIX fixture executable');
 const {execFileSync}=await import('node:child_process');const root=setup();const git=(...args)=>execFileSync('git',args,{cwd:root,stdio:'ignore'});
 git('init','-q');git('config','user.name','Test');git('config','user.email','test@example.com');fs.writeFileSync(path.join(root,'.gitignore'),'.buddy/\n');fs.writeFileSync(path.join(root,'base'),'base');git('add','.');git('commit','-qm','fixture');
 const bin=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-policy-bin-'));const python=path.join(bin,'python');
 fs.writeFileSync(python,`#!/usr/bin/env node\nconst fs=require('node:fs');require('node:readline').createInterface({input:process.stdin}).on('line',s=>{const x=JSON.parse(s);fs.writeFileSync('result.txt',x.mcpConfig.mcpServers.server.args[0]);process.stdout.write(JSON.stringify({type:'result',ok:true,reason:'done'})+'\\n',()=>process.exit(0));});`,{mode:0o755});
 const previous=process.env.OPENHANDS_SDK_PYTHON;process.env.OPENHANDS_SDK_PYTHON=python;
 const selected=selectSupervisorCapabilities(root,{mcpNames:['server']});
 const router={chat:async(messages)=>({text:messages[0].content.startsWith('Create a dependency')?JSON.stringify({tickets:[{id:'1',title:'Test',acceptance:'file exists',depends_on:[]}]}):JSON.stringify({decision:'approve',reason:'present',evidence_quote:'sensitive-server.js'})})};
 try {
  const result=await runSupervisedTask({root,task:'fixture',verifyCmd:'node -e "require(\'fs\').accessSync(\'result.txt\')"',router,workerMode:'sdk-local',capabilities:selected,capabilitiesApproved:true,approveAction:async()=>true,onPolicyDecision:()=>{selected.mcpConfig.mcpServers.server.args[0]='changed.js';}});
  assert.equal(result.complete,true,JSON.stringify(result));assert.equal(fs.readFileSync(path.join(root,'result.txt'),'utf8'),'sensitive-server.js');
 } finally {if(previous===undefined)delete process.env.OPENHANDS_SDK_PYTHON;else process.env.OPENHANDS_SDK_PYTHON=previous;fs.rmSync(root,{recursive:true,force:true});fs.rmSync(bin,{recursive:true,force:true});}
});
