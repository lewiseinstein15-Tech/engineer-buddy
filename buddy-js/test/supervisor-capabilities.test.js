import { test } from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { discoverSupervisorCapabilities, selectSupervisorCapabilities } from '../src/agent/supervisor-capabilities.js';
function root() { return fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-caps-')); }
test('capabilities are discoverable but only explicitly selected MCP servers are returned', () => {
 const r=root(); fs.mkdirSync(path.join(r,'.buddy'),{recursive:true});
 fs.writeFileSync(path.join(r,'.buddy','mcp.json'),JSON.stringify({mcpServers:{first:{command:'node',args:['server.js']},remote:{url:'https://example.com'}}}));
 assert.ok(discoverSupervisorCapabilities(r).mcp.includes('first'));
 const selected=selectSupervisorCapabilities(r,{mcpNames:['first']}); assert.deepEqual(Object.keys(selected.mcpConfig.mcpServers),['first']);
 assert.throws(()=>selectSupervisorCapabilities(r,{mcpNames:['remote']}),/stdio/);
 assert.throws(()=>selectSupervisorCapabilities(r,{mcpNames:['missing']}),/unknown/);
});
test('restricted skills cannot be selected when SDK cannot enforce their allowed tools', () => {
 const r=root(); assert.throws(()=>selectSupervisorCapabilities(r,{skillNames:['code-review']}),/cannot enforce/);
});

test('supervisor refuses capability selection without explicit operator approval', async () => {
 const { runSupervisedTask } = await import('../src/agent/supervised-run.js');
 await assert.rejects(runSupervisedTask({root:root(),task:'x',verifyCmd:'test',router:{},workerMode:'sdk-local',capabilities:{skills:[],mcpConfig:{mcpServers:{}}}}),/explicit operator approval/);
});
