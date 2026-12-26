import { test } from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import {execFileSync} from 'node:child_process';
import {createStagedWorkspace} from '../src/workers/staged-workspace.js';
function repo() { const root=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-stage-test-')); const git=(...a)=>execFileSync('git',a,{cwd:root,stdio:'ignore'});git('init','-q');git('config','user.name','Test');git('config','user.email','test@example.test');fs.writeFileSync(path.join(root,'.gitignore'),'.buddy/\nignored.txt\n');fs.writeFileSync(path.join(root,'a.txt'),'original\n');git('add','.');git('commit','-qm','initial');return root; }
test('staged changes remain separate until explicit approval, then replace a single file', async () => {
 const root=repo();const s=createStagedWorkspace(root);try {
  fs.writeFileSync(path.join(s.workspace,'a.txt'),'changed\n');
  assert.equal(fs.readFileSync(path.join(root,'a.txt'),'utf8'),'original\n');
  let preview; const denied=await s.promote(async p=>{preview=p;return false;}); assert.equal(denied.ok,false);assert.equal(preview.before,'original\n');assert.equal(preview.after,'changed\n');assert.equal(fs.readFileSync(path.join(root,'a.txt'),'utf8'),'original\n');
  assert.equal((await s.promote(async()=>true)).ok,true); assert.equal(fs.readFileSync(path.join(root,'a.txt'),'utf8'),'changed\n');
 } finally {s.close();} assert.equal(fs.existsSync(s.workspace),false);
});
test('supports reviewed creation; refuses conflicts and changed approval preview', async () => {
 const root=repo();const s=createStagedWorkspace(root);try {
  fs.writeFileSync(path.join(s.workspace,'new.txt'),'new\n');
  await assert.rejects(s.promote(async()=>{fs.writeFileSync(path.join(s.workspace,'new.txt'),'different');return true;}),/changed after approval/);
  await assert.rejects(s.promote(async()=>{fs.writeFileSync(path.join(root,'new.txt'),'conflict');return true;}),/conflicting/);
  fs.unlinkSync(path.join(root,'new.txt')); assert.equal((await s.promote(async()=>true)).ok,true);assert.equal(fs.readFileSync(path.join(root,'new.txt'),'utf8'),'different');
 } finally {s.close();}
});
test('refuses unsafe staged artifacts, deletion, multiple files, binary, and host changes', async () => {
 const root=repo();const s=createStagedWorkspace(root);try {
  const staged=path.join(s.workspace,'a.txt'); fs.symlinkSync('/etc/passwd',path.join(s.workspace,'link')); assert.throws(()=>s.inspect(),/symlink/);fs.unlinkSync(path.join(s.workspace,'link'));
  fs.writeFileSync(path.join(s.workspace,'.env'),'secret');assert.throws(()=>s.inspect(),/protected/);fs.unlinkSync(path.join(s.workspace,'.env'));
  fs.unlinkSync(staged);assert.throws(()=>s.inspect(),/deletion/);fs.writeFileSync(staged,'changed');fs.writeFileSync(path.join(s.workspace,'another.txt'),'a');assert.throws(()=>s.inspect(),/exactly one/);fs.unlinkSync(path.join(s.workspace,'another.txt'));
  fs.writeFileSync(staged,Buffer.from([0,1]));assert.throws(()=>s.inspect(),/binary/);fs.writeFileSync(staged,'changed');
  fs.writeFileSync(path.join(root,'a.txt'),'other writer');assert.throws(()=>s.inspect(),/checkout changed/);
 } finally {s.close();}
});
test('denies absent or throwing approval and never changes checkout', async () => {
 const root=repo();const s=createStagedWorkspace(root);try {fs.writeFileSync(path.join(s.workspace,'a.txt'),'changed');await assert.rejects(s.promote(),/approval/);assert.equal((await s.promote(async()=>{throw new Error('cancel');})).ok,false);assert.equal(fs.readFileSync(path.join(root,'a.txt'),'utf8'),'original\n');}finally{s.close();}
});
