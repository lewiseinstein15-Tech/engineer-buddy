import { test } from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { runOpenHandsSdk } from '../src/workers/openhands-sdk.js';
function fake() {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-sdk-test-')); const program=path.join(dir,'worker');
 fs.writeFileSync(program,`#!/usr/bin/env node\nconst readline=require('node:readline');const r=readline.createInterface({input:process.stdin});let n=0;r.on('line',line=>{if(n++===0){console.log(JSON.stringify({type:'event',kind:'ActionEvent',tool:'file_editor'}));console.log(JSON.stringify({type:'approval',actions:[{tool:'file_editor',action:{path:'a.txt',command:'create'}}]}));}else{const x=JSON.parse(line);process.stdout.write(JSON.stringify({type:'result',ok:x.allow===true,reason:x.allow?'approved':'denied'})+'\\n',()=>process.exit(0));}});`); fs.chmodSync(program,0o755); return {dir,program};
}
test('SDK adapter requires explicit approval; absent handler denies', async (t) => {
 if(process.platform==='win32') return t.skip('requires POSIX executable'); const {dir,program}=fake();
 const events=[]; const denied=await runOpenHandsSdk({root:dir,prompt:'x',python:program,env:{PATH:process.env.PATH,SECRET_CANARY:'do-not-pass'},onEvent:e=>events.push(e)});
 assert.equal(denied.ok,false); assert.equal(denied.reason,'denied'); assert.deepEqual(events,[{type:'workerEvent',kind:'ActionEvent',tool:'file_editor'}]);
 let seen; const allowed=await runOpenHandsSdk({root:dir,prompt:'x',python:program,approve:async(a)=>{seen=a;return true;},env:{PATH:process.env.PATH}});
 assert.equal(allowed.ok,true); assert.equal(seen[0].action.path,'a.txt');
});
test('SDK adapter denies ambiguous decisions and failures in approval handlers', async (t) => {
 if(process.platform==='win32') return t.skip('requires POSIX executable'); const {dir,program}=fake();
 for (const approve of [async()=> 'yes', async()=>{throw new Error('failed');}]) {
  assert.equal((await runOpenHandsSdk({root:dir,prompt:'x',python:program,approve,env:{PATH:process.env.PATH}})).ok,false);
 }
});
