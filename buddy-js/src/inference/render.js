// render.js — plain-text tables for the CLI and REPL. No color assumptions;
// callers can post-process. Every column is derived from the registry, so a
// status here is the same status the router sees.

const STATUS_MARK = {
  AVAILABLE: 'ok',
  'REQUIRES API KEY': 'key',
  'AUTHENTICATION REQUIRED': 'auth',
  'RATE LIMITED': 'rate',
  'TEMPORARILY UNAVAILABLE': 'down',
  DISCONTINUED: 'gone',
  UNVERIFIED: '?',
  RESTRICTED: 'restricted',
};

function pad(s, n) {
  const v = String(s ?? '');
  return v.length > n ? v.slice(0, Math.max(0, n - 1)) + '…' : v.padEnd(n);
}

function trunc(s, n) {
  const v = String(s ?? '');
  return v.length > n ? v.slice(0, Math.max(0, n - 1)) + '…' : v;
}

export function formatQuota(q = {}) {
  const bits = [];
  if (q.rpm) bits.push(`${q.rpm}/min`);
  if (q.rph) bits.push(`${q.rph}/hr`);
  if (q.rpd) bits.push(`${q.rpd}/day`);
  if (q.tpd) bits.push(`${q.tpd} tok/day`);
  if (q.monthlyCalls) bits.push(`${q.monthlyCalls}/mo`);
  if (q.neuronsPerDay) bits.push(`${q.neuronsPerDay} neurons/day`);
  return bits.join(' · ') || '—';
}

export function formatUsage(u = {}) {
  const bits = [];
  if (u.minuteRequests) bits.push(`${u.minuteRequests}/min`);
  if (u.dayRequests) bits.push(`${u.dayRequests}/day`);
  if (u.dayTokens) bits.push(`${u.dayTokens} tok`);
  return bits.join(' · ') || '—';
}

export function capsString(c = {}) {
  const bits = [];
  if (c.text) bits.push('text');
  if (c.vision) bits.push('vision');
  if (c.tools) bits.push('tools');
  if (c.structured) bits.push('json');
  if (c.reasoning) bits.push('reason');
  if (c.embeddings) bits.push('embed');
  if (c.coding) bits.push('code');
  return bits.join(',') || '—';
}

export function renderProviders(rows, { all = false } = {}) {
  const list = all ? rows : rows.filter((r) => r.status !== 'DISCONTINUED');
  const head = `${pad('provider', 20)} ${pad('status', 24)} ${pad('on', 3)} ${pad('free', 5)} ${pad('auth', 9)} ${pad('mdls', 5)} ${pad('quota', 24)} ${pad('used', 16)} ${pad('checked', 20)} docs`;
  const lines = [head, '-'.repeat(Math.min(180, head.length + 20))];
  for (const r of list) {
    lines.push(
      `${pad(r.id, 20)} ${pad(`${STATUS_MARK[r.status] || '?'} ${r.status}`, 24)} ${pad(r.enabled ? 'yes' : 'no', 3)} ${pad(r.free === true ? 'yes' : r.free === false ? 'no' : '?', 5)} ${pad(r.auth?.present ? 'set' : r.auth?.required ? 'missing' : 'none', 9)} ${pad(r.modelCount ?? 0, 5)} ${pad(formatQuota(r.quota), 24)} ${pad(formatUsage(r.usage), 16)} ${pad(r.lastCheckAt ? r.lastCheckAt.slice(0, 19).replace('T', ' ') : '—', 20)} ${trunc(r.docsUrl || '', 40)}`
    );
  }
  return lines.join('\n');
}

export function renderModels(rows) {
  const head = `${pad('provider', 14)} ${pad('model', 48)} ${pad('ctx', 9)} ${pad('caps', 26)} ${pad('free', 5)} provider-name`;
  const lines = [head, '-'.repeat(Math.min(180, head.length + 20))];
  for (const m of rows) {
    lines.push(
      `${pad(m.provider, 14)} ${pad(m.id, 48)} ${pad(m.context ? `${Math.round(m.context / 1000)}k` : '—', 9)} ${pad(capsString(m.capabilities), 26)} ${pad(m.free === true ? 'yes' : m.free === false ? 'no' : '?', 5)} ${trunc(m.name || '', 50)}`
    );
  }
  return lines.join('\n');
}

export function renderProviderDetail(view) {
  if (!view) return 'unknown provider';
  const models = Array.isArray(view.models) ? view.models : [];
  const lines = [
    `${view.name} (${view.id})`,
    `status:     ${view.status}${view.enabled ? ' · enabled' : ' · disabled'}`,
    `free:       ${view.free === true ? 'yes' : view.free === false ? 'no' : 'unknown'}`,
    `auth:       ${view.auth?.present ? `present (${view.auth.source})` : view.auth?.required ? `missing (${view.auth.missing?.join(', ') || 'credential'})` : 'not required'}`,
    `quota:      ${formatQuota(view.quota)}`,
    `used:       ${formatUsage(view.usage)}`,
    `last check: ${view.lastCheckAt || '—'}`,
    `models:     ${view.modelCount ?? models.length}`,
    `caps:       ${capsString(view.capabilities)}`,
    `docs:       ${view.docsUrl || '—'}`,
    `verified:   ${view.lastVerified || '—'}`,
  ];
  if (models.length) {
    lines.push('catalogue:');
    for (const m of models.slice(0, 20)) {
      lines.push(`  ${m.free === true ? 'free' : m.free === false ? 'paid' : '?   '} ${pad(m.id, 44)} ${pad(m.context ? `${Math.round(m.context / 1000)}k` : '—', 7)} ${capsString(m.capabilities)}`);
    }
    if (models.length > 20) lines.push(`  … ${models.length - 20} more (buddy models --provider ${view.id})`);
  }
  if (view.restrictions) lines.push(`restricted: ${view.restrictions}`);
  if (view.privacy?.retention) lines.push(`privacy:    ${view.privacy.retention}`);
  if (view.privacy?.training) lines.push(`training:   ${view.privacy.training}`);
  if (view.notes) lines.push(`notes:      ${view.notes}`);
  if (view.error) lines.push(`error:      ${view.error}`);
  return lines.join('\n');
}

export function renderDiscovery(report) {
  if (!report) return 'no discovery report';
  const s = report.summary || {};
  const lines = [
    `Discovery ${report.generatedAt}`,
    `sources: ${s.sourcesOk}/${s.sources} ok · providers: ${s.providers} · offers: ${s.offers} · actionable new: ${s.newProviders} · observations: ${s.observations || 0} · changed: ${s.changedProviders} · new models: ${s.newModels} · removed models: ${s.removedModels || 0} · conflicts: ${s.conflicts || 0} · disappeared: ${s.disappeared}`,
    '',
    'Sources:',
    ...(report.sources || []).map((x) => `  ${x.ok ? 'ok ' : 'ERR'} ${pad(x.id, 32)} ${x.candidates} providers, ${x.offers} offers${x.error ? ` — ${x.error}` : ''}`),
  ];
  if (report.changes?.newProviders?.length) {
    lines.push('', 'New providers:');
    for (const p of report.changes.newProviders.slice(0, 40)) lines.push(`  + ${pad(p.id, 28)} ${p.models} models  ${p.baseUrl || p.source}`);
  }
  if (report.changes?.changed?.length) {
    lines.push('', 'Changed providers:');
    for (const p of report.changes.changed.slice(0, 40)) lines.push(`  ~ ${pad(p.id, 28)} ${p.diffs.join('; ')}`);
  }
  if (report.changes?.removedModels?.length) {
    lines.push('', `Models no longer listed by a source (not deleted): ${report.changes.removedModels.length}`);
    for (const m of report.changes.removedModels.slice(0, 30)) lines.push(`  - ${pad(m.provider, 24)} ${m.model}`);
  }
  if (report.changes?.conflicts?.length) {
    lines.push('', `Source conflicts (left UNVERIFIED for review): ${report.changes.conflicts.length}`);
    for (const c of report.changes.conflicts.slice(0, 20)) lines.push(`  ! ${pad(c.id, 24)} ${c.field}: ${c.values.join(' vs ')}`);
  }
  if (report.changes?.disappeared?.length) {
    lines.push('', `Disappeared from sources (not deleted): ${report.changes.disappeared.join(', ')}`);
  }
  lines.push('', 'All candidates are UNVERIFIED. Apply with --apply, then verify with `buddy providers verify <id>`.');
  return lines.join('\n');
}

export function renderProbeResults(results) {
  const lines = [`${pad('provider', 20)} ${pad('result', 10)} ${pad('status', 24)} model / error`];
  for (const r of results) {
    lines.push(`${pad(r.id, 20)} ${pad(r.ok ? 'ok' : 'fail', 10)} ${pad(r.status, 24)} ${r.model || ''}${r.error ? ` — ${r.error}` : ''}`);
  }
  return lines.join('\n');
}
