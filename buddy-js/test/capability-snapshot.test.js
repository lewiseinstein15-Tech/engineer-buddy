import {test} from 'node:test';import assert from 'node:assert/strict';
import {createBuiltinCapabilityRegistry} from '../src/capabilities/registry.js';
import {serializeRegistry,parseRegistrySnapshot,MAX_REGISTRY_SNAPSHOT_BYTES} from '../src/capabilities/registry-snapshot.js';
test('snapshot round trip preserves metadata but cannot persist authorization or health',()=>{
 const registry=createBuiltinCapabilityRegistry(),text=serializeRegistry(registry),restored=parseRegistrySnapshot(text);
 assert.deepEqual(restored.list(),registry.list());assert.doesNotMatch(text,/"authorization"|"readiness"|"states"/);
 assert.ok(restored.list().every(e=>e.authorization==='not-evaluated'&&e.states.usable==='not-evaluated'));
});
test('snapshot rejects oversized, unknown, malformed and self-authorizing data',()=>{
 assert.throws(()=>parseRegistrySnapshot('x'.repeat(MAX_REGISTRY_SNAPSHOT_BYTES+1)),/too large/);
 for(const value of ['{',JSON.stringify({schemaVersion:2,entries:[]}),JSON.stringify({schemaVersion:1,entries:[],authorized:true}),JSON.stringify({schemaVersion:1,entries:[{id:'x',authorized:true}]}),JSON.stringify({schemaVersion:1,entries:Array(1001).fill({})})]) assert.throws(()=>parseRegistrySnapshot(value));
 const snapshot=JSON.parse(serializeRegistry(createBuiltinCapabilityRegistry()));snapshot.entries.push(snapshot.entries[0]);assert.throws(()=>parseRegistrySnapshot(JSON.stringify(snapshot)),/duplicate/);
 assert.throws(()=>serializeRegistry({list:()=>[]}),/registry/);
});
