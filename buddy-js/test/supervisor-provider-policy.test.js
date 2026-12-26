import {test} from 'node:test';import assert from 'node:assert/strict';
import {GatewayRouter} from '../src/brain/router.js';
import {restrictSupervisorProviders} from '../src/capabilities/supervisor-provider-policy.js';
import {runSupervisedTask} from '../src/agent/supervised-run.js';
test('restricted planner router never calls excluded adapters or offline fallback',async()=>{
 const calls=[];const original=new GatewayRouter(new Map([['allowed',{chat:async()=>{calls.push('allowed');throw new Error('offline');}}],['other',{chat:async()=>{calls.push('other');return {text:'x'};}}]]),{gatewayOrder:['other','allowed'],maxRoundTrips:1,offlineFallback:async()=>{calls.push('fallback');return {chat:async()=>({text:'x'})};}});
 const restricted=restrictSupervisorProviders(original,['allowed']);
 await assert.rejects(restricted.chat([{role:'user',content:'test'}],{chain:['other']}));
 assert.deepEqual(calls,['allowed']);assert.deepEqual([...restricted.gateways.keys()],['allowed']);assert.equal(restricted.offlineFallback,null);
});
test('provider grants are explicit, bounded, and reject unknown or non-router adapters',()=>{
 const router=new GatewayRouter(new Map([['local',{chat:async()=>({text:'ok'})}]]));
 for(const grant of [[],['local','local'],['missing'],['bad/name'],null]) assert.throws(()=>restrictSupervisorProviders(router,grant));
 assert.throws(()=>restrictSupervisorProviders({chat:async()=>{}},['local']),/GatewayRouter/);
 const a=['local'];const restricted=restrictSupervisorProviders(router,a);a.push('other');assert.deepEqual(restricted.order,['local']);
});
test('unsupported provider grant refuses before any worker or planner is invoked',async()=>{
 let calls=0;const router=new GatewayRouter(new Map([['actual',{chat:async()=>{calls++;return {text:'{}'};}}]]));
 await assert.rejects(runSupervisedTask({root:'/nonexistent',task:'x',verifyCmd:'test',router,workerMode:'legacy',supervisorProviderGrants:['missing']}),/unavailable/);
 assert.equal(calls,0);
});
