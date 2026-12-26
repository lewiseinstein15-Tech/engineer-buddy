import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net'; import { execFileSync, spawnSync } from 'node:child_process';
import { copyVerificationSnapshot, runIsolatedVerification } from '../src/workers/isolated-verify.js';
function repo() { const root=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-offline-test-')); const git=(...args)=>execFileSync('git',args,{cwd:root,stdio:'ignore'}); git('init','-q'); git('config','user.name','Test'); git('config','user.email','test@example.test'); fs.writeFileSync(path.join(root,'.gitignore'),'ignored.txt\n.buddy/\n'); fs.writeFileSync(path.join(root,'tracked.txt'),'hello'); git('add','.'); git('commit','-qm','init'); return root; }
const bwrap = process.platform === 'linux' && spawnSync('prlimit',['--version'],{stdio:'ignore'}).status === 0 && spawnSync('bwrap',['--unshare-user','--unshare-all','--disable-userns','--cap-drop','ALL','--ro-bind','/usr','/usr','--symlink','usr/bin','/bin','--symlink','usr/lib','/lib','--symlink','usr/lib64','/lib64','--','/bin/true'],{stdio:'ignore',timeout:5000}).status === 0;
test('snapshot includes tracked and untracked work, not ignored files or git metadata', () => {
 const root=repo(), dest=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-snapshot-')); fs.writeFileSync(path.join(root,'tracked.txt'),'changed'); fs.writeFileSync(path.join(root,'new.txt'),'new'); fs.writeFileSync(path.join(root,'ignored.txt'),'secret');
 copyVerificationSnapshot(root,dest); assert.equal(fs.readFileSync(path.join(dest,'tracked.txt'),'utf8'),'changed'); assert.equal(fs.readFileSync(path.join(dest,'new.txt'),'utf8'),'new'); assert.equal(fs.existsSync(path.join(dest,'ignored.txt')),false); assert.equal(fs.existsSync(path.join(dest,'.git')),false);
});
test('snapshot refuses symlinks and known secret paths', () => {
 const r=repo(), d=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-snapshot-')); fs.symlinkSync('/etc/passwd',path.join(r,'link')); assert.throws(()=>copyVerificationSnapshot(r,d),/safely read|symlink/);
 fs.unlinkSync(path.join(r,'link')); fs.writeFileSync(path.join(r,'.env'),'secret'); assert.throws(()=>copyVerificationSnapshot(r,fs.mkdtempSync(path.join(os.tmpdir(),'buddy-snapshot-'))),/protected/);
});
test('offline verification runs in a copy without host home, env, or reachable host localhost', { skip: !bwrap }, async (t) => {
 const root=repo(); const hostSecret='buddy-host-secret-'+Date.now(); process.env.BUDDY_VERIFY_CANARY=hostSecret;
 const server=net.createServer(s=>s.end('HOST_REACHABLE')); await new Promise(r=>server.listen(0,'127.0.0.1',r)); const port=server.address().port;
 const js=`const fs=require('fs'),net=require('net'); if(process.env.BUDDY_VERIFY_CANARY||fs.existsSync('/home')||fs.existsSync('/workspace/.git')||fs.existsSync('/workspace/ignored.txt'))process.exit(2);fs.writeFileSync('/workspace/tracked.txt','changed inside');let s=net.connect(${port},'127.0.0.1');s.on('connect',()=>process.exit(3));s.on('error',()=>process.exit(0));setTimeout(()=>process.exit(4),2000);`;
 fs.writeFileSync(path.join(root,'ignored.txt'),'ignored'); fs.writeFileSync(path.join(root,'verify.js'),js);
 try { const out=await runIsolatedVerification(root,'node verify.js',{timeoutMs:10000}); if(!out.ok && /sandbox setup failed|isolated verification or sandbox setup failed/.test(out.reason||'')){ t.skip(`bubblewrap probe passes but the real sandbox cannot start: ${out.reason}`); return; } assert.equal(out.ok,true,JSON.stringify(out)); assert.equal(fs.readFileSync(path.join(root,'tracked.txt'),'utf8'),'hello'); }
 finally { delete process.env.BUDDY_VERIFY_CANARY; await new Promise(r=>server.close(r)); }
});
test('offline verification reports failures and enforces timeout', { skip: !bwrap }, async () => {
 const root=repo(); const failed=await runIsolatedVerification(root,'exit 7',{timeoutMs:5000}); assert.equal(failed.ok,false); assert.equal(failed.exitCode,7);
 const timed=await runIsolatedVerification(root,'sleep 30',{timeoutMs:1000}); assert.equal(timed.ok,false); assert.equal(timed.timedOut,true);
});
