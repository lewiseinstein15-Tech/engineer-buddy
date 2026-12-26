// Read-only capability catalog presentation. It never authorizes or runs tools.
import { createBuiltinCapabilityRegistry } from '../capabilities/registry.js';
import { safeText } from './supervisor-ui.js';
import { inspectCapabilityFiles } from '../capabilities/local-inspection.js';
import { discoverLocalCapabilityMetadata } from '../capabilities/local-discovery.js';
import { c } from './ui.js';

export function renderCapabilityInspection(category = '', { root, home, config } = {}) {
  const input = String(category || '').trim();
  const parts = input ? input.split(/\s+/) : [];
  const checkLocal = parts.includes('--check-local');
  const discover = parts.includes('--discover');
  const rest = parts.filter(p => p !== '--check-local' && p !== '--discover');
  if (rest.length > 1 || parts.filter(p => p === '--check-local').length > 1 || parts.filter(p => p === '--discover').length > 1) return '  Usage: /capabilities [category] [--check-local] [--discover]';
  const filter = rest[0] || '';
  let entries;
  try { entries = createBuiltinCapabilityRegistry().list({ category: filter || undefined }); }
  catch { return '  Unknown category. Use /capabilities or /capabilities <category>.'; }
  const lines = ['', c.cyan('  ── CAPABILITY CATALOG ────────────────────────────'),
    '  Curated metadata only · listing does not grant permission',
    c.dim('  Installation, configuration, authorization and health are not evaluated.'), ''];
  if (!entries.length) lines.push('  No curated entries for this category.');
  for (const e of entries) {
    lines.push(`  ${c.bold(safeText(e.name, 100))}  ${c.dim(`[${safeText(e.category, 40)}] ${safeText(e.id, 80)}`)}`);
    lines.push(`    ${safeText(e.description, 180)}`);
    if (checkLocal) lines.push(`    ${c.dim(`Source file: ${inspectCapabilityFiles(e).module} · not a runtime health check`)}`);
    lines.push(`    ${c.dim(`Risk: ${safeText(e.risk, 20)} · ${safeText(e.limitations[0] || 'Readiness not evaluated.', 180)}`)}`);
  }
  if (discover) {
    const found=discoverLocalCapabilityMetadata({root,home,config});
    lines.push('', c.bold('  Locally configured metadata'), c.dim('  No servers contacted · names may be sensitive · no authorization implied'));
    for (const [label,group] of [['Skills',found.skills],['MCP servers',found.mcp],['Plugins',found.plugins],['Providers',found.providers]]) {
      const names=group.entries.map(e=>safeText(e.name,64)).join(', ') || 'none observed';
      lines.push(`    ${label}: ${names}${group.omitted ? ` (+${group.omitted} omitted)` : ''}`);
    }
    if (found.warnings.length) lines.push(`    ${c.yellow('Inspection warnings:')} ${found.warnings.join(', ')}`);
  }
  lines.push('', c.dim('  /capabilities <category> --check-local --discover · buddy capabilities for JSON'), '');
  return lines.join('\n');
}
