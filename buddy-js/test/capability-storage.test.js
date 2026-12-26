import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createBuiltinCapabilityRegistry} from '../src/capabilities/registry.js';
import {saveRegistrySnapshot,loadRegistrySnapshot} from '../src/capabilities/registry-storage.js';
import {MAX_REGISTRY_SNAPSHOT_BYTES} from '../src/capabilities/registry-snapshot.js';
test('explicit bounded registry storage round trips with restrictive file permissions',{skip:process.platform==='win32'?'registry storage requires O_NOFOLLOW (POSIX only)':false},()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-registry-')),file=path.join(dir,'registry.json');try{
 const registry=createBuiltinCapabilityRegistry();saveRegistrySnapshot(file,registry);assert.deepEqual(loadRegistrySnapshot(file).list(),registry.list());
 if(process.platform!=='win32')assert.equal(fs.statSync(file).mode&0o777,0o600);
 saveRegistrySnapshot(file,registry);assert.equal(fs.readdirSync(dir).length,1);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('storage refuses symlink, non-regular, oversized and incompatible inputs',{skip:process.platform==='win32'?'registry storage requires O_NOFOLLOW (POSIX only)':false},()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-registry-'));try{
 const target=path.join(dir,'target'),link=path.join(dir,'link');fs.writeFileSync(target,'untouched');
 if(process.platform!=='win32'){fs.symlinkSync(target,link);assert.throws(()=>saveRegistrySnapshot(link,createBuiltinCapabilityRegistry()),/regular file/);assert.throws(()=>loadRegistrySnapshot(link));assert.equal(fs.readFileSync(target,'utf8'),'untouched');}
 assert.throws(()=>loadRegistrySnapshot(dir),/regular file/);
 fs.writeFileSync(target,'x'.repeat(MAX_REGISTRY_SNAPSHOT_BYTES+1));assert.throws(()=>loadRegistrySnapshot(target),/too large/);
 fs.writeFileSync(target,'{"schemaVersion":99,"entries":[]}');assert.throws(()=>loadRegistrySnapshot(target),/unsupported/);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('invalid writes do not replace the existing snapshot',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-registry-')),file=path.join(dir,'registry.json');try{fs.writeFileSync(file,'original');assert.throws(()=>saveRegistrySnapshot(file,{}));assert.equal(fs.readFileSync(file,'utf8'),'original');}finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('registry storage refuses honestly on platforms without O_NOFOLLOW',()=>{
 if(process.platform!=='win32')return;
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-registry-'));
 try{assert.throws(()=>saveRegistrySnapshot(path.join(dir,'registry.json'),createBuiltinCapabilityRegistry()),/unsupported on this platform/);
 assert.throws(()=>loadRegistrySnapshot(path.join(dir,'registry.json')),/unsupported on this platform/);
 assert.equal(fs.readdirSync(dir).length,0,'a refusal writes nothing');}
 finally{fs.rmSync(dir,{recursive:true,force:true});}
});
