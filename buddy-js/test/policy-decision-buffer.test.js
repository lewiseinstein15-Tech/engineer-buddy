import {test} from 'node:test';import assert from 'node:assert/strict';import {createPolicyDecisionBuffer} from '../src/capabilities/decision-buffer.js';
const entry=(outcome='deny')=>({policy:'supervisor-sdk-file-scope',outcome,reason:'scope_mismatch',phase:'action',path:'PRIVATE_PATH',command:'PRIVATE_COMMAND',selectionHash:'PRIVATE_HASH'});
test('bounded policy summaries retain only approved fields and expose dropped entries',()=>{
 const b=createPolicyDecisionBuffer({maxEntries:2});b.record(entry());b.record(entry());b.record(entry());
 const s=b.snapshot();assert.equal(s.dropped,1);assert.deepEqual(s.records.map(x=>x.sequence),[2,3]);assert.doesNotMatch(JSON.stringify(s),/PRIVATE_/);
 s.records[0].reason='modified';assert.equal(b.snapshot().records[0].reason,'scope_mismatch');
});
test('unknown decision kinds fail closed from the summary and are counted',()=>{
 const b=createPolicyDecisionBuffer();assert.equal(b.record({policy:'unknown',outcome:'allow',reason:'x'}),false);assert.equal(b.snapshot().rejected,1);
 for(const size of [0,1001,1.5])assert.throws(()=>createPolicyDecisionBuffer({maxEntries:size}),/size/);
});
