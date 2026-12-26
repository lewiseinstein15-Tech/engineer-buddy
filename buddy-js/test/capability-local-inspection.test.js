import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';
import {inspectCapabilityFiles} from '../src/capabilities/local-inspection.js';import {renderCapabilityInspection} from '../src/terminal/capability-ui.js';
test('source inspection only checks bounded files; it never imports or executes them',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-local-inspect-'));try{
  fs.mkdirSync(path.join(root,'src'));fs.mkdirSync(path.join(root,'test'));
  fs.writeFileSync(path.join(root,'src','bad.js'),`require('node:fs').writeFileSync(${JSON.stringify(path.join(root,'marker'))},'BAD')`);
  fs.writeFileSync(path.join(root,'test','x.js'),'x');
  const result=inspectCapabilityFiles({module:'src/bad.js',evidence:['test/x.js','test/missing.js','../secrets']},{root});
  assert.equal(result.module,'present');assert.deepEqual(result.evidence.map(e=>e.status),['present','missing','unsupported']);assert.equal(fs.existsSync(path.join(root,'marker')),false);
  if(process.platform!=='win32'){fs.symlinkSync('/etc/passwd',path.join(root,'src','link.js'));assert.equal(inspectCapabilityFiles({module:'src/link.js'},{root}).module,'unsupported');}
  assert.equal(inspectCapabilityFiles({module:'src/../../etc/passwd'},{root}).module,'unsupported');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('CLI and original TUI label source checks and do not claim health or authorization',()=>{
 const p=spawnSync(process.execPath,['src/index.js','capabilities','--category','worker','--check-local'],{encoding:'utf8',cwd:process.cwd(),timeout:10000});
 assert.equal(p.status,0,p.stderr);const data=JSON.parse(p.stdout);assert.equal(data.capabilities.length,2);
 assert.ok(data.capabilities.every(e=>e.localInspection.module==='present'&&e.states.authorized==='not-evaluated'&&e.states.healthy==='not-evaluated'));
 assert.match(renderCapabilityInspection('worker --check-local'),/Source file: present.*not a runtime health check/);
});
