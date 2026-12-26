// Opt-in metadata-only observations of existing local configuration. Does not
// start services, read credentials into output, grant rights, or prove health.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { loadSkills } from '../skills/loader.js';
import { loadMcpConfig } from '../tools/mcp.js';
import { discoverPlugins } from '../plugins.js';
const CAP = 200;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const unknown = Object.freeze({authorized:'not-evaluated',healthy:'not-evaluated',usable:'not-evaluated'});
function limit(rows) { return { entries:rows.slice(0,CAP), omitted:Math.max(0,rows.length-CAP) }; }
function safeConfig(root) {
  const file=path.join(root,'.buddy','mcp.json');
  try {
    const stat=fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256000) return 'unavailable';
    return 'present';
  } catch(e) { return e.code === 'ENOENT' ? 'absent' : 'unavailable'; }
}
export function discoverLocalCapabilityMetadata({root=process.cwd(),home=os.homedir(),config=null} = {}) {
  const warnings=[]; let skillRows=[],mcpRows=[],pluginRows=[],providerRows=[];
  try {
    const result=loadSkills({root,home});
    skillRows=result.skills.filter(x=>NAME.test(x.name)).map(x=>({name:x.name,source:['bundled','plugin','personal','project'].includes(x.source)?x.source:'unknown',modelInvocable:!x.disableModelInvocation,toolRestricted:Array.isArray(x.allowedTools),...unknown}));
    if(result.warnings.length)warnings.push('skill_warnings');
  } catch {warnings.push('skills_unavailable');}
  const mcpState=safeConfig(root);
  if(mcpState==='present') {
    try {const cfg=loadMcpConfig(root);mcpRows=Object.keys(cfg?.mcpServers || {}).filter(n=>NAME.test(n)).sort().map(name=>({name,configured:true,...unknown}));}
    catch {warnings.push('mcp_config_invalid');}
  } else if(mcpState==='unavailable') warnings.push('mcp_config_unavailable');
  try {
    const result=discoverPlugins({root,home});
    pluginRows=result.plugins.filter(x=>NAME.test(x.name)).map(x=>({name:x.name,source:['project','personal'].includes(x.source)?x.source:'unknown',enabled:x.enabled===true,...unknown}));
    if(result.warnings.length)warnings.push('plugin_warnings');
  } catch {warnings.push('plugins_unavailable');}
  if(config?.gateways && typeof config.gateways==='object' && !Array.isArray(config.gateways)) {
    providerRows=Object.entries(config.gateways).filter(([name])=>NAME.test(name)).sort(([a],[b])=>a.localeCompare(b)).map(([name,cfg])=>({name,enabled:cfg?.enabled===true,...unknown}));
  }
  return {schemaVersion:1,scope:'local-metadata-only',notice:'No servers or providers were contacted. Names may be sensitive; authorization and health are not evaluated.',
    skills:limit(skillRows),mcp:{config:mcpState,...limit(mcpRows)},plugins:limit(pluginRows),providers:limit(providerRows),warnings};
}
