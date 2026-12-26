import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';
import {discoverLocalCapabilityMetadata} from '../src/capabilities/local-discovery.js';import {renderCapabilityInspection} from '../src/terminal/capability-ui.js';
test('discovery reports names and states without starting processes or exposing configuration',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-discovery-')),home=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-discovery-home-'));
 try{
  const buddy=path.join(root,'.buddy');fs.mkdirSync(path.join(buddy,'harness','skills','test-skill'),{recursive:true});
  fs.writeFileSync(path.join(buddy,'harness','skills','test-skill','SKILL.md'),'---\nname: test-skill\ndescription: PRIVATE_SKILL_DESCRIPTION\n---\nPRIVATE_SKILL_BODY');
  const marker=path.join(root,'spawned');fs.writeFileSync(path.join(buddy,'mcp.json'),JSON.stringify({mcpServers:{demo:{command:'node',args:['-e',`require('fs').writeFileSync(${JSON.stringify(marker)},'bad')`],env:{API_KEY:'PRIVATE_MCP_KEY'}}}}));
  fs.mkdirSync(path.join(buddy,'plugins','sample'),{recursive:true});fs.writeFileSync(path.join(buddy,'plugins','sample','buddy.plugin.json'),JSON.stringify({name:'sample',version:'1',description:'PRIVATE_PLUGIN_DESCRIPTION'}));
  const config={gateways:{ollama:{enabled:true,baseUrl:'PRIVATE_URL',apiKey:'PRIVATE_PROVIDER_KEY'},duckai:{enabled:false}}};
  const out=discoverLocalCapabilityMetadata({root,home,config});assert.ok(out.skills.entries.some(x=>x.name==='test-skill'));assert.ok(out.mcp.entries.some(x=>x.name==='demo'&&x.configured));assert.ok(out.plugins.entries.some(x=>x.name==='sample'));
  assert.ok(out.providers.entries.some(x=>x.name==='ollama'&&x.enabled));assert.equal(fs.existsSync(marker),false);assert.doesNotMatch(JSON.stringify(out),/PRIVATE_|spawned/);
  for(const group of [out.skills,out.mcp,out.plugins,out.providers])assert.ok(group.entries.every(x=>x.authorized==='not-evaluated'&&x.healthy==='not-evaluated'));
  const tui=renderCapabilityInspection('--discover',{root,home,config});assert.match(tui,/test-skill/);assert.match(tui,/demo/);assert.doesNotMatch(tui,/PRIVATE_/);assert.equal(fs.existsSync(marker),false);
 }finally{fs.rmSync(root,{recursive:true,force:true});fs.rmSync(home,{recursive:true,force:true});}
});
test('invalid MCP config is reported honestly without echoing contents',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-discovery-')),home=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-discovery-home-'));try{
 fs.mkdirSync(path.join(root,'.buddy'));fs.writeFileSync(path.join(root,'.buddy','mcp.json'),'PRIVATE_INVALID_JSON');
 const result=discoverLocalCapabilityMetadata({root,home});assert.ok(result.warnings.includes('mcp_config_invalid'));assert.equal(result.mcp.entries.length,0);assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
 }finally{fs.rmSync(root,{recursive:true,force:true});fs.rmSync(home,{recursive:true,force:true});}
});
test('CLI discovery is opt-in and configured servers are not started',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-discovery-cli-'));try{
 fs.mkdirSync(path.join(root,'.buddy'));fs.writeFileSync(path.join(root,'.buddy','mcp.json'),JSON.stringify({mcpServers:{demo:{command:'should-not-start',args:[]}}}));
 const p=spawnSync(process.execPath,['src/index.js','capabilities','--discover','--dir',root],{cwd:process.cwd(),encoding:'utf8',timeout:10000});assert.equal(p.status,0,p.stderr);
 const out=JSON.parse(p.stdout);assert.ok(out.discovery.mcp.entries.some(x=>x.name==='demo'));assert.equal(out.discovery.mcp.entries[0].authorized,'not-evaluated');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
