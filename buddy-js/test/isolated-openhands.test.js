import {test} from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net'; import {execFileSync,spawnSync} from 'node:child_process';
import {runIsolatedOpenHands} from '../src/workers/isolated-openhands.js'; import {runSupervisedTask} from '../src/agent/supervised-run.js'; import {probeOfflineVerification} from '../src/workers/isolated-verify.js';
function repo(){const r=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-worker-test-'));const git=(...a)=>execFileSync('git',a,{cwd:r,stdio:'ignore'});git('init','-q');git('config','user.name','Test');git('config','user.email','test@example.test');fs.writeFileSync(path.join(r,'.gitignore'),'.buddy/\n');fs.writeFileSync(path.join(r,'base.txt'),'base');git('add','.');git('commit','-qm','init');return r;}
const usable=probeOfflineVerification().ok && spawnSync('/usr/bin/socat',['-V'],{stdio:'ignore'}).status===0;
function fakePython(port, marker){
 const runtime=fs.mkdtempSync(path.join(os.homedir(),'buddy-runtime-')),prefix=path.join(runtime,'env'),base=path.join(runtime,'base');fs.mkdirSync(path.join(prefix,'bin'),{recursive:true});fs.mkdirSync(path.join(prefix,'site'));fs.mkdirSync(base); const python=path.join(prefix,'bin','python');
 const js=`#!${process.execPath}\nconst fs=require('fs'),net=require('net'),readline=require('readline');if(process.argv.includes('-I')){console.log(JSON.stringify({python:${JSON.stringify(python)},prefix:${JSON.stringify(prefix)},base:${JSON.stringify(base)},site:${JSON.stringify(path.join(prefix,'site'))},sdk:'fixture'}));process.exit(0)}\nconst rl=readline.createInterface({input:process.stdin});let n=0;rl.on('line',line=>{if(n++===0){console.log(JSON.stringify({type:'approval',actions:[{tool:'terminal',action:{command:'fixture security probe'}}]}));}else{if(!JSON.parse(line).allow){console.log(JSON.stringify({type:'result',ok:false,reason:'denied'}));return process.exit(0)}let socket=net.connect(${port},'127.0.0.1');const save=(network)=>{fs.writeFileSync('/workspace/generated.txt',JSON.stringify({hostMarker:fs.existsSync(${JSON.stringify(marker)}),secret:process.env.HOST_SECRET_CANARY||null,key:process.env.LLM_API_KEY,hostNetwork:network}));console.log(JSON.stringify({type:'result',ok:true,reason:'fixture complete'}));process.exit(0)};socket.on('connect',()=>save(true));socket.on('error',()=>save(false));setTimeout(()=>save(true),1500);}});`;
 fs.writeFileSync(python,js,{mode:0o755});return {python,runtime};
}
test('isolated mode requires offline verification and rejects capabilities',async()=>{
 await assert.rejects(runSupervisedTask({root:repo(),task:'x',verifyCmd:'test',router:{},workerMode:'sdk-isolated'}),/requires offline verification/);
 await assert.rejects(runSupervisedTask({root:repo(),task:'x',verifyCmd:'test',router:{},workerMode:'sdk-isolated',verifyMode:'offline',capabilities:{},capabilitiesApproved:true}),/capability selection requires SDK worker/);
});
test('isolated worker fails closed without approval or provider configuration',async()=>{
 const root=repo();assert.match((await runIsolatedOpenHands({root,prompt:'x'})).reason,/approval/);
 if(usable){const r=await runIsolatedOpenHands({root,prompt:'x',approve:async()=>true,env:{PATH:process.env.PATH}});assert.equal(r.ok,false);assert.match(r.reason,/LLM_MODEL/);}
});
test('isolated protocol fixture cannot see host marker, secret or host localhost; promotion is separately approved', {skip:!usable}, async(t)=>{
 const root=repo(), marker=path.join(os.tmpdir(),`buddy-secret-${process.pid}-${Date.now()}`);fs.writeFileSync(marker,'secret');const server=net.createServer(s=>s.end('HOST'));await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const {python,runtime}=fakePython(server.address().port,marker);const env={PATH:process.env.PATH,LLM_MODEL:'openai/example-model',LLM_BASE_URL:'https://example.com/v1',LLM_API_KEY:'provider-secret',HOST_SECRET_CANARY:'very-secret'};
 try {
  const denied=await runIsolatedOpenHands({root,prompt:'x',python,env,timeoutMs:15000,approve:async(a)=>a[0].tool!=='promote_staged_file'});
  if(!denied.ok && /sandbox setup failed|isolated verification or sandbox setup failed|SDK worker exited (126|127)|bwrap/i.test(denied.reason||'')){ t.skip(`bubblewrap probe passes but the isolated worker runtime cannot start here: ${denied.reason}`); return; }
  assert.equal(denied.ok,false,JSON.stringify(denied));assert.equal(fs.existsSync(path.join(root,'generated.txt')),false);
  let preview;const allowed=await runIsolatedOpenHands({root,prompt:'x',python,env,timeoutMs:15000,approve:async(a)=>{if(a[0].tool==='promote_staged_file')preview=a[0].action;return true;}});
  assert.equal(allowed.ok,true,JSON.stringify(allowed));const data=JSON.parse(fs.readFileSync(path.join(root,'generated.txt'),'utf8'));assert.deepEqual(data,{hostMarker:false,secret:null,key:'sandbox-proxy-token',hostNetwork:false});assert.equal(preview.path,'generated.txt');
 }finally{await new Promise(r=>server.close(r));fs.rmSync(runtime,{recursive:true,force:true});fs.unlinkSync(marker);}
});
