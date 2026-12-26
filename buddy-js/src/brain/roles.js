// Optional operator-declared per-role gateway order. Gateway order expresses a
// preference, never a measured quality or guarantee of model independence.
export function classifyRole({ index = 1, planMode = false, lastTool = null, task = '', hasImages = false } = {}) {
  if (hasImages) return 'vision';
  if (planMode || index === 1 || lastTool === 'todo') return 'planning';
  if (/^(fs_write|fs_replace|fs_edit|fs_append|bash|test|git_write)$/.test(String(lastTool || ''))) return 'coding';
  if (/\b(simulat(?:e|ion)|scientific|geometry|visuali[sz]ation|data analysis)\b/i.test(String(task))) return 'specialized';
  return 'primary';
}

export function roleChain(role, roles, order, pinned = null) {
  if (!roles || typeof roles !== 'object' || !Array.isArray(order) || !order.length || !Array.isArray(roles[role])) return null;
  const allowed = new Set(order); const seen = new Set();
  const requested = roles[role].filter((n) => typeof n === 'string' && allowed.has(n) && !seen.has(n) && seen.add(n));
  if (!requested.length) return null;
  const all = [...requested, ...order.filter((n) => !seen.has(n))];
  if (pinned && allowed.has(pinned)) return [pinned, ...all.filter((n) => n !== pinned)];
  return all;
}
