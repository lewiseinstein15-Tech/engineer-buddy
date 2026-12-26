// Selection is operator-driven. Listing does not launch servers or send data.
import { loadSkills } from '../skills/loader.js';
import { loadMcpConfig } from '../tools/mcp.js';

export function discoverSupervisorCapabilities(root) {
  const { skills } = loadSkills({ root });
  const servers = loadMcpConfig(root)?.mcpServers || {};
  return { skills: skills.map((s) => ({ name: s.name, description: s.description, source: s.source, restricted: Array.isArray(s.allowedTools) })), mcp: Object.keys(servers).sort() };
}
export function selectSupervisorCapabilities(root, { skillNames = [], mcpNames = [] } = {}) {
  if (!Array.isArray(skillNames) || !Array.isArray(mcpNames) || skillNames.length > 5 || mcpNames.length > 3) throw new Error('capability selection exceeds limits');
  const { skills } = loadSkills({ root });
  const selected = [...new Set(skillNames)].map((name) => {
    const skill = skills.find((s) => s.name === name);
    if (!skill) throw new Error(`unknown skill: ${name}`);
    if (Array.isArray(skill.allowedTools)) throw new Error(`skill ${name} requires tool restrictions that the SDK adapter cannot enforce`);
    if (skill.body.length > 12000) throw new Error(`skill ${name} exceeds the size limit`);
    return { name: skill.name, body: skill.body };
  });
  const available = loadMcpConfig(root)?.mcpServers || {};
  const servers = Object.create(null);
  for (const name of new Set(mcpNames)) {
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name) || !Object.hasOwn(available, name)) throw new Error(`unknown MCP server: ${name}`);
    const cfg = available[name];
    if (cfg.url || typeof cfg.command !== 'string' || !cfg.command || !Array.isArray(cfg.args) || cfg.args.some((arg) => typeof arg !== 'string') || Object.keys(cfg.env || {}).length) throw new Error(`MCP server ${name} must be stdio with no configured environment; remote and credential-bearing servers are not supported`);
    servers[name] = { command: cfg.command, args: cfg.args };
  }
  return { skills: selected, mcpConfig: { mcpServers: servers } };
}
