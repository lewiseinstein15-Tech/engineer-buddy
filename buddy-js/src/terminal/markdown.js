// markdown.js — markdown-lite renderer for Buddy's replies (zero-dependency).
// Keyless models answer in markdown, so the REPL renders it like Claude Code
// does: headings, bullets, inline code, bold, fenced code blocks, quotes.
//
// renderMarkdown(md, {color, width}) -> string with ANSI codes (or plain when NO_COLOR).

import { strWidth, wrapContent, truncateAnsi } from './text.js';

const CODE_TOKEN = '\u0000BUDDYCODE';

function inline(s, c) {
  let out = String(s ?? '');
  // protect inline code spans from other transforms
  const codes = [];
  out = out.replace(/`([^`]+)`/g, (_, k) => {
    codes.push(k);
    return `${CODE_TOKEN}${codes.length - 1}${CODE_TOKEN}`;
  });
  // links: [text](url) -> text + dim url (URLs may contain balanced parens)
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/(?:[^\s()]|\([^\s()]*\))+)\)/g, (_, t, u) => `${t}${c.dim(` (${u})`)}`);
  // bold / italic
  out = out.replace(/\*\*([^*]+)\*\*/g, (_, t) => c.bold(t));
  out = out.replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, (_, p, t) => `${p}${c.italic(t)}`);
  // bare urls
  out = out.replace(/(^|[\s])(https?:\/\/[^\s<)]+)/g, (_, p, u) => `${p}${c.underline(u)}`);
  // restore code spans
  out = out.replace(new RegExp(`${CODE_TOKEN}(\\d+)${CODE_TOKEN}`, 'g'), (_, i) => c.cyan(codes[Number(i)] ?? ''));
  return out;
}

// ── Markdown tables ─────────────────────────────────────────────────────────
// Models emit GitHub-flavoured tables constantly (comparisons, gap lists).
// Before this, every `|` line fell through as prose and the terminal wrapped
// it into an unreadable ribbon. The parser is intentionally small: header +
// separator + rows, escaped pipes, inline code, alignment, no nested tables.

function splitTableRow(line) {
  let s = String(line ?? '').trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '`') inCode = !inCode;
    if (ch === '\\' && s[i + 1] === '|') {
      cur += '|';
      i += 1;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function tableSeparator(line) {
  const cells = splitTableRow(line);
  if (cells.length < 2) return null;
  if (!cells.every((cell) => /^:?-{3,}:?$/.test(cell.replace(/\s+/g, '')))) return null;
  return cells.map((cell) => {
    const t = cell.replace(/\s+/g, '');
    if (t.startsWith(':') && t.endsWith(':')) return 'center';
    if (t.endsWith(':')) return 'right';
    return 'left';
  });
}

function plainCell(cell) {
  return String(cell ?? '')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_~]/g, '')
    .trim();
}

function tableStart(lines, i) {
  if (!String(lines[i] ?? '').includes('|')) return null;
  const aligns = tableSeparator(lines[i + 1]);
  if (!aligns) return null;
  const header = splitTableRow(lines[i]);
  if (header.length < 2 || header.length !== aligns.length) return null;
  return { header, aligns };
}

function tableRows(lines, i) {
  const rows = [];
  let j = i;
  while (j < lines.length && String(lines[j]).trim() && String(lines[j]).includes('|')) {
    rows.push(splitTableRow(lines[j]));
    j += 1;
  }
  return { rows, end: j };
}

function wrapCell(text, width) {
  const out = [];
  for (const line of wrapContent(text, width)) {
    if (strWidth(line) <= width) out.push(line);
    else out.push(...wrapContent(line, width));
  }
  return out.length ? out : [''];
}

function padCell(text, width, align) {
  const visible = strWidth(text);
  const gap = Math.max(0, width - visible);
  if (align === 'right') return ' '.repeat(gap) + text;
  if (align === 'center') {
    const left = Math.floor(gap / 2);
    return ' '.repeat(left) + text + ' '.repeat(gap - left);
  }
  return text + ' '.repeat(gap);
}

function renderTableFallback(header, rows, { color: c, indent }) {
  const out = [];
  for (const row of rows) {
    const parts = header.map((h, i) => `${c.dim(`${plainCell(h)}:`)} ${inline(row[i] ?? '', c)}`).join(' · ');
    out.push(`${indent}${c.cyan('•')} ${parts}`);
  }
  return out;
}

function renderTable(header, aligns, rows, { color: c, indent, width }) {
  const cols = header.length;
  const avail = Math.max(20, width - strWidth(indent) - 1);
  // Too many columns for a phone/SSH terminal: vertical cards stay readable.
  if (cols > 6 || avail < cols * 7 + 4) return renderTableFallback(header, rows, { color: c, indent });

  const plainRows = rows.map((row) => header.map((_, i) => plainCell(row[i] ?? '')));
  const natural = header.map((h, i) =>
    Math.max(3, strWidth(plainCell(h)), ...plainRows.map((row) => strWidth(row[i] ?? '')))
  );
  const overhead = 3 * cols + 1;
  const widths = natural.slice();
  let total = widths.reduce((n, w) => n + w, 0) + overhead;
  while (total > avail) {
    let idx = -1;
    for (let i = 0; i < widths.length; i++) {
      if (widths[i] > 3 && (idx === -1 || widths[i] > widths[idx])) idx = i;
    }
    if (idx === -1) return renderTableFallback(header, rows, { color: c, indent });
    widths[idx] -= 1;
    total -= 1;
  }

  const border = (left, mid, right) => `${indent}${c.dim(left + widths.map((w) => '─'.repeat(w + 2)).join(mid) + right)}`;
  const out = [border('┌', '┬', '┐')];
  const renderRow = (cells, isHeader = false) => {
    const wrapped = widths.map((w, i) => {
      const text = plainCell(cells[i] ?? '');
      return wrapCell(text, w).map((line) => {
        const styled = inline(line, c);
        return isHeader ? c.bold(c.cyan(styled)) : styled;
      });
    });
    const height = Math.max(1, ...wrapped.map((lines) => lines.length));
    for (let line = 0; line < height; line++) {
      const body = widths
        .map((w, i) => ` ${padCell(wrapped[i][line] ?? '', w, isHeader ? 'left' : aligns[i])} `)
        .join(c.dim('│'));
      out.push(`${indent}${c.dim('│')}${body}${c.dim('│')}`);
    }
  };
  renderRow(header, true);
  out.push(border('├', '┼', '┤'));
  for (const row of rows) renderRow(row);
  out.push(border('└', '┴', '┘'));
  return out;
}

/**
 * Render markdown-ish text for the terminal.
 * Supported: fenced code blocks, # headings, -/* bullets, 1. lists,
 * > quotes, **bold**, *italic*, `code`, [text](url), bare URLs.
 */
export function renderMarkdown(md, { color = null, indent = '', width = 0 } = {}) {
  const c = color || {
    dim: (x) => x,
    bold: (x) => x,
    italic: (x) => x,
    cyan: (x) => x,
    green: (x) => x,
    yellow: (x) => x,
    underline: (x) => x,
    gray: (x) => x,
  };
  const lines = String(md ?? '').split('\n');
  const out = [];
  let inCode = false;
  let codeLang = '';
  const cols = width > 0 ? width : Math.min(100, process.stdout?.columns || 100);

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!inCode && /^\s*```/.test(raw)) {
      inCode = true;
      codeLang = raw.replace(/^\s*```/, '').trim();
      const label = codeLang ? `─ ${codeLang} ` : '';
      out.push(`${indent}${c.dim('  ┌' + label + '─'.repeat(Math.max(2, 26 - label.length)))}`);
      continue;
    }
    if (inCode) {
      if (/^\s*```/.test(raw)) {
        inCode = false;
        out.push(`${indent}${c.dim('  └' + '─'.repeat(26))}`);
      } else {
        out.push(`${indent}${c.gray(`  │ ${raw}`)}`);
      }
      continue;
    }
    if (!raw.trim()) {
      out.push('');
      continue;
    }
    const table = tableStart(lines, i);
    if (table) {
      const { rows, end } = tableRows(lines, i + 2);
      out.push(...renderTable(table.header, table.aligns, rows, { color: c, indent, width: cols }));
      i = end - 1;
      continue;
    }
    const h = raw.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      const level = h[1].length;
      const text = inline(h[2], c);
      out.push(`${indent}${level <= 2 ? c.bold(c.cyan(text)) : c.bold(text)}`);
      continue;
    }
    const bullet = raw.match(/^(\s*)[-*]\s+(.*)$/);
    if (bullet) {
      out.push(`${indent}${bullet[1]}${c.cyan('•')} ${inline(bullet[2], c)}`);
      continue;
    }
    const num = raw.match(/^(\s*)(\d+)[.)]\s+(.*)$/);
    if (num) {
      out.push(`${indent}${num[1]}${c.bold(c.cyan(`${num[2]}.`))} ${inline(num[3], c)}`);
      continue;
    }
    const quote = raw.match(/^\s*>\s?(.*)$/);
    if (quote) {
      out.push(`${indent}${c.gray(`  │ ${inline(quote[1], c)}`)}`);
      continue;
    }
    out.push(`${indent}${inline(raw, c)}`);
  }
  if (inCode) out.push(`${indent}${c.dim('  └' + '─'.repeat(26))}`);
  return out.join('\n');
}

/**
 * Very short plain-text summary of a markdown reply (for transcript exports
 * and session titles): first heading or first sentence, max ~80 chars.
 */
export function mdTitle(md) {
  const s = String(md ?? '').replace(/```[\s\S]*?```/g, ' ');
  const h = s.match(/^#{1,4}\s+(.+)$/m);
  const first = (h ? h[1] : s).trim().replace(/[*`>]/g, '');
  const line = first.split('\n').find((l) => l.trim()) || '(reply)';
  return line.length > 80 ? `${line.slice(0, 77)}…` : line;
}
