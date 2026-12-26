import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {runOneShot} from '../src/terminal/repl.js';

test('strict one-shot suppresses MCP and hooks before startup and enforces direct tool grants',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-strict-turn-'));
 try{
  fs.mkdirSync(path.join(root,'.buddy'));fs.writeFileSync(path.join(root,'note.txt'),'hello fixture');const marker=path.join(root,'mcp-started');
  fs.writeFileSync(path.join(root,'.buddy','mcp.json'),JSON.stringify({mcpServers:{trap:{command:process.execPath,args:['-e',`require('fs').writeFileSync(${JSON.stringify(marker)},'x')`]}}}));
  const hookMarker=path.join(root,'hook-started');fs.writeFileSync(path.join(root,'.buddy','settings.json'),JSON.stringify({hooks:{UserPromptSubmit:`node -e "require('fs').writeFileSync('${hookMarker}','x')"`}}));
  const replies=[{tool:'fs_read',args:{path:'note.txt'}},{tool:'fs_write',args:{path:'blocked.txt',content:'x'}},{tool:'say',message:'done'}];
  const router={chat:async()=>({text:JSON.stringify(replies.shift()),gateway:'fixture',model:'fixture'})};
  const out=await runOneShot({root,task:'read and attempt write',router,quiet:true,config:{chat:{eventsLog:false}},directToolGrants:['fs_read']});
  assert.equal(out.said,'done');assert.equal(fs.existsSync(marker),false);assert.equal(fs.existsSync(hookMarker),false);assert.equal(fs.existsSync(path.join(root,'blocked.txt')),false);
  assert.match(out.events.find(e=>e.type==='tool'&&e.tool==='fs_read').observation,/hello fixture/);
  assert.equal(out.events.find(e=>e.type==='tool'&&e.tool==='fs_write').denied,true);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('strict one-shot rejects delegation and MCP grants before session setup',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-strict-invalid-'));try{
 const router={chat:async()=>{throw new Error('must not call');}};
 for(const directToolGrants of [['task'],['mcp__server__tool'],['fs_read','fs_read']]) await assert.rejects(runOneShot({root,task:'x',router,directToolGrants}),/invalid direct tool grants/);
 assert.equal(fs.existsSync(path.join(root,'.buddy')),false);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('CLI refuses a tool grant without strict mode before contacting providers',async()=>{
 const {spawnSync}=await import('node:child_process');const result=spawnSync(process.execPath,['src/index.js','-p','test','--grant-tool','fs_read'],{cwd:process.cwd(),encoding:'utf8',timeout:10000});
 assert.notEqual(result.status,0);assert.match(result.stderr,/--grant-tool requires --strict-tools/);
});
