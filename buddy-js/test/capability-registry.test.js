import { test } from 'node:test'; import assert from 'node:assert/strict';
import { CapabilityRegistry, createBuiltinCapabilityRegistry, validateCapability } from '../src/capabilities/registry.js';
const descriptor = () => ({ id:'tool.example', name:'Example', category:'tool', description:'A test tool', version:'1', source:'fixture', module:'test/fixture.js', risk:'high', permissions:['network'], dependencies:[], platforms:['linux'], evidence:['test/capability-registry.test.js'], limitations:['Not a real tool.'] });
test('registry is metadata only, with readiness and authorization unevaluated', () => {
 const r=new CapabilityRegistry([descriptor()]); const e=r.get('tool.example');
 assert.equal(e.authorization,'not-evaluated'); assert.equal(e.readiness,'not-evaluated'); assert.equal(e.metadata.entrypoint,e.module); assert.equal(e.metadata.trust,'not-assessed'); assert.equal(e.metadata.inputSchema,'not-documented'); assert.equal(typeof r.execute,'undefined');
 assert.equal(r.get('missing'),null); assert.deepEqual(r.list({category:'worker'}),[]);
});
test('registry rejects malformed, duplicated, executable or self-authorizing metadata', () => {
 const base=descriptor(); assert.throws(()=>new CapabilityRegistry([base,base]),/duplicate/);
 assert.throws(()=>validateCapability({...base,id:'../escape'}),/invalid/);
 assert.throws(()=>validateCapability({...base,category:'shell-code'}),/invalid/);
 assert.throws(()=>validateCapability({...base,authorized:true}),/unsupported/);
 assert.throws(()=>validateCapability({...base,run:()=>{}}),/unsupported/);
 assert.throws(()=>validateCapability({...base,permissions:['network','network']}),/duplicate/);
 const withGetter={...base}; Object.defineProperty(withGetter,'source',{get(){throw new Error('should not run');},enumerable:true}); assert.throws(()=>validateCapability(withGetter),/unsupported/);
});
test('registry copies inputs and outputs, preventing metadata mutation', () => {
 const d=descriptor(), r=new CapabilityRegistry([d]); d.permissions.push('admin');
 const out=r.get(d.id); out.permissions.push('admin'); assert.deepEqual(r.get(d.id).permissions,['network']);
});
test('built-in entries are bounded, sorted and do not claim availability', () => {
 const r=createBuiltinCapabilityRegistry(); const all=r.list(); assert.equal(all.length,11); assert.ok(['agent','worker','provider','tool','skill','mcp','workflow','extension'].every(category=>all.some(e=>e.category===category)));  assert.deepEqual(all.map(x=>x.id),[...all.map(x=>x.id)].sort());
 assert.ok(all.every(x=>x.readiness==='not-evaluated' && x.authorization==='not-evaluated'));
 assert.equal(r.list({category:'worker'}).length,2); assert.throws(()=>r.list({category:'garbage'}),/category/);
});

test('CLI lists curated metadata without claiming readiness or starting a worker', async () => {
 const { spawnSync } = await import('node:child_process');
 const result=spawnSync(process.execPath,['src/index.js','capabilities','--category','worker'],{cwd:process.cwd(),encoding:'utf8',timeout:10000});
 assert.equal(result.status,0,result.stderr); const data=JSON.parse(result.stdout);
 assert.match(data.notice,/not evaluated/); assert.equal(data.capabilities.length,2); assert.ok(data.capabilities.every(x=>x.authorization==='not-evaluated'));
 const invalid=spawnSync(process.execPath,['src/index.js','capabilities','--category','bad'],{cwd:process.cwd(),encoding:'utf8',timeout:10000}); assert.equal(invalid.status,2); assert.match(invalid.stderr,/invalid capability category/);
});
