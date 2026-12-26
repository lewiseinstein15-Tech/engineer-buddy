// Metadata only. Registration, discovery or listing never authorizes execution.
// Existing permission checks and approval gates remain the source of authority.
export const CAPABILITY_SCHEMA_VERSION = 1;
const CATEGORIES = new Set(['agent', 'worker', 'provider', 'model', 'tool', 'skill', 'mcp', 'workflow', 'extension']);
const RISKS = new Set(['low', 'medium', 'high', 'unknown']);
const FIELDS = new Set(['id', 'name', 'category', 'description', 'version', 'source', 'module', 'risk', 'permissions', 'dependencies', 'platforms', 'evidence', 'limitations']);
const ID = /^[a-z0-9][a-z0-9._-]{0,79}$/;
function text(value, label, max = 240) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f\x7f-\x9f]/.test(value)) throw new TypeError(`invalid capability ${label}`);
  return value.trim();
}
function list(value, label, max = 20) {
  if (!Array.isArray(value) || value.length > max) throw new TypeError(`invalid capability ${label}`);
  const values = value.map(v => text(v, label));
  if (new Set(values).size !== values.length) throw new TypeError(`duplicate capability ${label}`);
  return values;
}
export function validateCapability(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) throw new TypeError('capability must be a plain object');
  for (const key of Reflect.ownKeys(input)) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (typeof key !== 'string' || !FIELDS.has(key) || !descriptor || !('value' in descriptor)) throw new TypeError('unsupported capability field');
  }
  for (const key of FIELDS) if (!Object.hasOwn(input, key)) throw new TypeError(`missing capability field: ${key}`);
  const id = text(input.id, 'id', 80), category = text(input.category, 'category', 40), risk = text(input.risk, 'risk', 20);
  if (!ID.test(id) || !CATEGORIES.has(category) || !RISKS.has(risk)) throw new TypeError('invalid capability id, category, or risk');
  return {
    id, name: text(input.name, 'name'), category, description: text(input.description, 'description', 1000),
    version: text(input.version, 'version', 80), source: text(input.source, 'source', 200), module: text(input.module, 'module', 240), risk,
    permissions: list(input.permissions, 'permissions'), dependencies: list(input.dependencies, 'dependencies'), platforms: list(input.platforms, 'platforms'),
    evidence: list(input.evidence, 'evidence'), limitations: list(input.limitations, 'limitations'),
  };
}

export class CapabilityRegistry {
  #entries = new Map();
  constructor(entries = []) {
    if (!Array.isArray(entries) || entries.length > 1000) throw new TypeError('invalid capability list');
    for (const entry of entries) this.register(entry);
  }
  register(entry) {
    const validated = validateCapability(entry);
    if (this.#entries.size >= 1000) throw new Error('capability registry capacity exceeded');
    if (this.#entries.has(validated.id)) throw new Error(`duplicate capability id: ${validated.id}`);
    this.#entries.set(validated.id, validated);
    return validated.id;
  }
  get(id) {
    const entry = this.#entries.get(id);
    // Runtime readiness and authorization are deliberately not inferred from
    // registration. Callers must use the actual policy and runtime preflight.
    return entry ? { schemaVersion: CAPABILITY_SCHEMA_VERSION, ...structuredClone(entry),
      metadata: { entrypoint: entry.module, inputSchema: 'not-documented', outputSchema: 'not-documented',
        environment: { platforms: [...entry.platforms], dependencies: [...entry.dependencies] },
        trust: 'not-assessed', provenance: { source: entry.source, integrity: 'not-assessed' },
        compatibility: 'not-assessed', tests: [...entry.evidence], health: 'not-evaluated', featureFlags: 'not-assessed', rollbackTarget: 'not-assessed' },
      states: { discovered: true, installed: 'not-evaluated', configured: 'not-evaluated', authorized: 'not-evaluated', healthy: 'not-evaluated', usable: 'not-evaluated' },
      readiness: 'not-evaluated', authorization: 'not-evaluated' } : null;
  }
  list({ category } = {}) {
    if (category !== undefined && !CATEGORIES.has(category)) throw new TypeError('invalid capability category');
    return [...this.#entries.keys()].sort().map(id => this.get(id)).filter(entry => category === undefined || entry.category === category);
  }
}

// Curated starting points, not a comprehensive discovery or health report.
export function createBuiltinCapabilityRegistry() {
  return new CapabilityRegistry([
    { id: 'supervisor.openhands-sdk-local', name: 'OpenHands SDK local worker', category: 'worker', version: 'experimental', source: 'built-in', module: 'src/workers/openhands-sdk.js', description: 'Local SDK worker with pending-action approval.', risk: 'high', permissions: ['host-execution', 'workspace-write', 'provider-network'], dependencies: ['openhands-sdk', 'openhands-tools'], platforms: ['local'], evidence: ['test/openhands-sdk.test.js', 'docs/openhands-supervisor.md'], limitations: ['Not sandboxed.', 'Action approval is not a security boundary.'] },
    { id: 'supervisor.openhands-sdk-isolated', name: 'OpenHands SDK experimental isolated worker', category: 'worker', version: 'experimental', source: 'built-in', module: 'src/workers/isolated-openhands.js', description: 'Linux namespace worker with staged promotion and limited model egress.', risk: 'high', permissions: ['sandbox-execution', 'provider-network', 'approved-workspace-promotion'], dependencies: ['openhands-sdk', 'openhands-tools', 'bubblewrap', 'prlimit', 'socat'], platforms: ['linux'], evidence: ['test/isolated-openhands.test.js', 'docs/openhands-supervisor.md'], limitations: ['Not security-audited or suitable for hostile multi-tenant use.', 'Promotion is limited to one text file per ticket.'] },
    { id: 'tool.local-files', name: 'Local workspace tools', category: 'tool', version: 'bundled', source: 'built-in', module: 'src/tools/local.js', description: 'Local file and shell tool implementations.', risk: 'high', permissions: ['workspace-read', 'workspace-write', 'host-execution'], dependencies: [], platforms: ['local'], evidence: ['test/local-tools.test.js', 'test/permissions.test.js'], limitations: ['Availability and individual permissions are not evaluated.', 'Host execution is not isolated by this registry.'] },
    { id: 'provider.ollama', name: 'Ollama provider adapter', category: 'provider', version: 'bundled', source: 'built-in', module: 'src/brain/gateways/ollama.js', description: 'Adapter for an Ollama endpoint.', risk: 'unknown', permissions: ['provider-network', 'data-disclosure'], dependencies: ['ollama-service'], platforms: ['local', 'remote'], evidence: ['src/brain/gateways/ollama.js'], limitations: ['No service, model, modality or health probe was performed.'] },
    { id: 'provider.duckai', name: 'DuckAI provider adapter', category: 'provider', version: 'bundled', source: 'built-in', module: 'src/brain/gateways/duckai.js', description: 'Adapter for the DuckAI gateway.', risk: 'unknown', permissions: ['provider-network', 'data-disclosure'], dependencies: ['remote-service'], platforms: ['network'], evidence: ['src/brain/gateways/duckai.js'], limitations: ['Availability and actual supported models are not evaluated.'] },
    { id: 'skill.loader', name: 'Skill loader', category: 'skill', version: 'bundled', source: 'built-in', module: 'src/skills/loader.js', description: 'Discovers skill playbooks from bundled, plugin, personal and project locations.', risk: 'high', permissions: ['workspace-read', 'instruction-disclosure'], dependencies: [], platforms: ['local'], evidence: ['test/skillsv2.test.js'], limitations: ['Skill content is untrusted instruction data.', 'Listing is not approval.'] },
    { id: 'mcp.client', name: 'MCP client', category: 'mcp', version: 'bundled', source: 'built-in', module: 'src/tools/mcp.js', description: 'Client for configured MCP servers.', risk: 'high', permissions: ['host-execution', 'network', 'data-disclosure'], dependencies: [], platforms: ['local', 'network'], evidence: ['test/mcp.test.js'], limitations: ['Servers may execute code or access the network.', 'Server readiness and authorization are not evaluated.'] },
    { id: 'extension.plugins', name: 'Plugin manager', category: 'extension', version: 'bundled', source: 'built-in', module: 'src/plugins.js', description: 'Existing plugin discovery and management.', risk: 'high', permissions: ['host-execution', 'workspace-read', 'network'], dependencies: [], platforms: ['local'], evidence: ['src/plugins.js', 'test/v039.test.js'], limitations: ['Not an isolated extension sandbox.', 'Installed plugins are not enumerated here.'] },
    { id: 'agent.subagents', name: 'Subagent orchestration', category: 'agent', version: 'bundled', source: 'built-in', module: 'src/agent/subagents.js', description: 'Existing subagent definitions and delegation.', risk: 'high', permissions: ['provider-network', 'tool-execution'], dependencies: [], platforms: ['local'], evidence: ['test/subagents.test.js'], limitations: ['Does not establish an isolated worker boundary.'] },
    { id: 'workflow.supervisor', name: 'Ticket supervisor', category: 'workflow', version: 'experimental', source: 'built-in', module: 'src/agent/supervisor.js', description: 'Dependency-ordered supervisor planning, work and review.', risk: 'high', permissions: ['worker-execution', 'verification'], dependencies: [], platforms: ['local'], evidence: ['test/supervisor.test.js'], limitations: ['Final review is not human approval.', 'Runtime mode determines isolation and access.'] },
    { id: 'verification.offline', name: 'Offline verification', category: 'tool', version: 'experimental', source: 'built-in', module: 'src/workers/isolated-verify.js', description: 'Run a verification command inside a Linux namespace on a copied workspace.', risk: 'high', permissions: ['sandbox-execution'], dependencies: ['bubblewrap', 'prlimit', 'git'], platforms: ['linux'], evidence: ['test/isolated-verify.test.js', 'docs/openhands-supervisor.md'], limitations: ['Not an independently audited sandbox.', 'Ignored dependencies and Git metadata are excluded.'] },
  ]);
}
