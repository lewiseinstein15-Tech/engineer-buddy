// Human-facing, bounded renderers: model/tool text is untrusted terminal data.
import { c } from './ui.js';
import { wrapContent } from './text.js';

export function safeText(value, max = 500) {
  const text = String(value ?? '').replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
}
function detailLines(value, max = 900) {
  // Preserve useful test/error lines, but never forward terminal controls.
  const clean = String(value ?? '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '').replace(/\r/g, '').trim();
  const clipped = clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
  return clipped.split('\n').map((line) => line.trim()).filter(Boolean);
}
function details(text, cols = 85, max = 900) {
  const width = Math.max(12, Math.min(90, cols - 7));
  return detailLines(text, max).flatMap((line) => wrapContent(line, width)).map((line) => `      ${c.dim(line)}`).join('\n');
}
function wrapped(label, value, cols = 85) {
  const prefix = `  ${label}  `;
  const width = Math.max(12, Math.min(90, cols - prefix.length));
  const lines = wrapContent(safeText(value, 500), width);
  return lines.map((line, i) => `${i ? ' '.repeat(prefix.length) : prefix}${line}`).join('\n');
}
export function supervisorHeader(task, verify, { columns = 85, workerMode = 'legacy', verifyMode = 'local' } = {}) {
  return [
    '', c.cyan('  ── OPENHANDS SUPERVISOR ──────────────────────────'),
    `  ${c.bold('Buddy')} plans & reviews  ${c.dim('·')}  ${c.bold('OpenHands')} works`,
    `  ${c.yellow(workerMode === 'sdk-isolated' ? 'EXPERIMENTAL ISOLATED WORKER · NOT SECURITY-AUDITED' : workerMode === 'sdk-local' ? 'SDK ACTION APPROVAL · LOCAL EXECUTION IS NOT SANDBOXED' : 'HEADLESS AUTO-APPROVES ALL ACTIONS · NOT SANDBOXED')}`,
    wrapped('Task  ', task, columns), wrapped('Verify', verify, columns),
    `  ${c.dim(verifyMode === 'offline' ? 'Verification: offline sandbox on a copied workspace' : 'Verification runs on the host without isolation')}`,
    c.dim('  Ctrl+C / Esc to stop · review the full diff before use'), '',
  ].join('\n');
}
const WORKER_TOOLS = { file_editor: 'File editor', terminal: 'Terminal', task_tracker: 'Task tracker', finish: 'Finish tool' };
export function renderSupervisorEvent(event, { columns = 85 } = {}) {
  const id = safeText(event.id, 32), tag = id ? `#${id}` : '';
  switch (event.type) {
    case 'planning': return `  ${c.magenta('◈')} ${c.bold('Planning')} ${c.dim('breaking the request into tickets…')}`;
    case 'planReady': return [`\n  ${c.magenta('◈')} ${c.bold('Plan ready')} ${c.dim(`· ${event.tickets.length} tickets`)}`, ...event.tickets.flatMap((t) => {
      const title = safeText(t.title, 220), deps = t.depends_on.length ? `  (after ${t.depends_on.map((x) => '#' + safeText(x, 32)).join(', ')})` : '';
      const lines = wrapContent(`${title}${deps}`, Math.max(12, Math.min(90, columns - 11)));
      return lines.map((line, i) => i ? `          ${line}` : `    ${c.dim('○')} ${c.bold('#' + safeText(t.id, 32))}  ${line}`);
    })].join('\n');
    case 'assigned': return `\n  ${c.cyan('▶')} ${c.bold(`Ticket ${tag}`)} ${c.dim(`· attempt ${event.attempt}`)}\n${details(event.title, columns, 220)}\n    ${c.dim('OpenHands is working…')}`;
    case 'workerEvent': {
      const kind = safeText(event.kind, 60), tool = safeText(event.tool, 60);
      const name = WORKER_TOOLS[tool] || (tool ? `Tool ${tool}` : 'OpenHands');
      if (kind === 'ActionEvent') return `    ${c.dim('›')} ${name}: action`;
      if (kind === 'ObservationEvent') return `    ${c.dim('·')} ${name}: response received`;
      if (kind === 'AgentErrorEvent') return `    ${c.yellow('!')} ${name}: error event (details withheld)`;
      if (kind === 'MessageEvent') return `    ${c.dim('·')} OpenHands: message received`;
      return `    ${c.dim('·')} OpenHands: ${kind || 'event'}`;
    }
    case 'verifying': return `    ${c.blue('⚙')} ${c.bold('Verifying')} ${c.dim(tag === '#final' ? 'final result' : `ticket ${tag}`)}`;
    case 'verified': return `    ${event.ok ? c.green('✓') : c.red('✗')} ${event.ok ? 'Verification passed' : 'Verification failed'} ${c.dim(`· exit ${event.exitCode ?? 'unknown'}`)}`;
    case 'reviewing': return `    ${c.magenta('◇')} ${c.bold('Buddy reviewing')} ${c.dim(tag === '#final' ? 'the whole task' : `ticket ${tag}`)}`;
    case 'approved': return `    ${c.green('✓')} ${c.bold(`Approved ${tag}`)}\n${details(event.reason, columns)}`;
    case 'retry': return `    ${c.yellow('↻')} ${c.bold(`Revision requested ${tag}`)}\n${details(event.reason, columns)}`;
    case 'blocked': return `    ${c.red('✗')} ${c.bold(`Blocked ${tag}`)}\n${details(event.reason, columns)}`;
    case 'finalApproved': return `\n  ${c.green('●')} ${c.bold('Final review approved')}\n${details(event.reason, columns)}`;
    case 'finalBlocked': return `\n  ${c.red('●')} ${c.bold('Final review blocked')}\n${details(event.reason, columns)}`;
    default: return '';
  }
}
// The original TUI keeps its detailed legacy progress renderer. Typed events
// supplement it only where there is no equivalent legacy display.
export function renderSupervisorStreamEvent(event) {
  if (event?.schemaVersion !== 1 || event.type !== 'approval.resolved') return '';
  const outcome = event.payload?.outcome;
  const subject = event.payload?.phase === 'promotion' ? 'Promotion permission' : 'Action permission';
  switch (outcome) {
    case 'approved': return `    ${c.green('✓')} ${subject} granted ${c.dim('· execution not yet confirmed')}`;
    case 'denied': return `    ${c.yellow('✗')} ${subject} denied`;
    case 'cancelled': return `    ${c.yellow('!')} ${subject} cancelled`;
    case 'unavailable': return `    ${c.yellow('!')} ${subject} could not be resolved`;
    default: return '';
  }
}
export function supervisorResult(result, { columns = 85 } = {}) {
  const tickets = Array.isArray(result.tickets) ? result.tickets : [];
  const approved = tickets.filter((t) => t.status === 'approved').length;
  const label = result.complete ? 'COMPLETE' : result.aborted ? 'INTERRUPTED' : 'INCOMPLETE';
  const mark = result.complete ? c.green('✓') : c.yellow('!');
  const lines = ['', c.cyan('  ── SUPERVISOR RESULT ─────────────────────────────'),
    `  ${mark} ${c.bold(label)}  ${c.dim(`· ${approved} of ${tickets.length} tickets approved`)}`, '', `  ${c.bold('Tickets')}`];
  if (!tickets.length) lines.push(`    ${c.dim('No tickets available.')}`);
  for (const t of tickets) {
    const status = t.status === 'approved' ? 'APPROVED' : t.status === 'blocked' ? 'BLOCKED' : t.status === 'working' ? 'INTERRUPTED' : 'NOT STARTED';
    const symbol = t.status === 'approved' ? c.green('✓') : t.status === 'blocked' ? c.red('✗') : c.dim('○');
    const titleLines = wrapContent(safeText(t.title || '(untitled)', 220), Math.max(12, Math.min(90, columns - 15)));
    lines.push(`    ${symbol} ${c.bold('#' + safeText(t.id, 32))}  ${titleLines[0]}`);
    for (const text of titleLines.slice(1)) lines.push(`          ${text}`);
    const attempts = Number.isInteger(t.attempts) ? ` · ${t.attempts} attempt${t.attempts === 1 ? '' : 's'}` : '';
    const check = t.verification ? ` · last check ${t.verification.ok ? 'passed' : 'failed'} (exit ${t.verification.exitCode ?? 'unknown'})` : ' · not verified';
    lines.push(`      ${c.dim(status + attempts + check)}`);
    if (t.status === 'blocked' && t.reason) lines.push(details(t.reason, columns, 700));
  }
  lines.push('', `  ${c.bold('Final checks')}`);
  if (result.finalVerification) lines.push(`    ${result.finalVerification.ok ? c.green('✓') : c.red('✗')} Verification ${result.finalVerification.ok ? 'passed' : 'failed'} ${c.dim(`· exit ${result.finalVerification.exitCode ?? 'unknown'}`)}`);
  else lines.push(`    ${c.dim('○ Final verification not run')}`);
  if (result.finalReview?.decision === 'approve') lines.push(`    ${c.green('✓')} Buddy review approved`);
  else if (result.finalReview) { lines.push(`    ${c.red('✗')} Buddy review did not approve`); if (result.finalReview.reason) lines.push(details(result.finalReview.reason, columns, 500)); }
  else lines.push(`    ${c.dim('○ Final review not run')}`);
  lines.push('', `  ${c.bold('Next step')}`, `    ${c.dim('Inspect the checkout and full diff; automated approval is not human approval.')}`, '');
  return lines.join('\n');
}
