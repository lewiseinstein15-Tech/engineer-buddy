#!/usr/bin/env node
// Render captured terminal output to a PNG with headless Chromium.
// Usage: node scripts/screenshot.mjs --title "buddy doctor" --command "buddy doctor" --in run.txt --out docs/screenshots/doctor.png [--width 1200] [--height 900]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const opt = (name, fallback = null) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const title = opt('title', 'buddy');
const command = opt('command', '');
const input = opt('in');
const out = opt('out');
const width = Number(opt('width', 1200));
const height = Number(opt('height', 900));
if (!input || !out) {
  console.error('usage: node scripts/screenshot.mjs --title T --in LOG --out PNG [--command CMD]');
  process.exit(2);
}

const FG = {
  30: '#6b7280', 31: '#f87171', 32: '#4ade80', 33: '#fbbf24', 34: '#60a5fa', 35: '#c084fc', 36: '#22d3ee', 37: '#e5e7eb',
  90: '#9ca3af', 91: '#fca5a5', 92: '#86efac', 93: '#fde68a', 94: '#93c5fd', 95: '#d8b4fe', 96: '#67e8f9', 97: '#f9fafb',
};
const BG = {
  40: '#111827', 41: '#7f1d1d', 42: '#14532d', 43: '#78350f', 44: '#1e3a8a', 45: '#581c87', 46: '#164e63', 47: '#e5e7eb',
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Minimal SGR renderer: enough for Buddy's own colors; other escapes are dropped. */
function ansiToHtml(text) {
  let out = '';
  let fg = null, bg = null, bold = false, dim = false, inverse = false;
  const span = (s) => {
    const style = [inverse ? `background:${fg || '#dbe4f0'};color:#0b1220` : fg && `color:${fg}`, !inverse && bg && `background:${bg}`, bold && 'font-weight:700', dim && 'opacity:.65'].filter(Boolean).join(';');
    return style ? `<span style="${style}">${esc(s)}</span>` : esc(s);
  };
  const re = /\x1b\[([0-9;]*)m/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    out += span(text.slice(last, m.index));
    const codes = m[1] ? m[1].split(';').map(Number) : [0];
    for (const n of codes) {
      if (n === 0) { fg = null; bg = null; bold = false; dim = false; inverse = false; }
      else if (n === 1) bold = true;
      else if (n === 7) inverse = true;
      else if (n === 27) inverse = false;
      else if (n === 2) dim = true;
      else if (n === 22) { bold = false; dim = false; }
      else if (n === 39) fg = null;
      else if (n === 49) bg = null;
      else if (FG[n]) fg = FG[n];
      else if (BG[n]) bg = BG[n];
    }
    last = re.lastIndex;
  }
  out += span(text.slice(last));
  return out;
}

const GLYPHS = { '☑': '[x]', '☐': '[ ]', '⏺': '*', '✎': '+', '⚙': '%', '⎿': '>', '⏸': '||' };
const raw = fs.readFileSync(input, 'utf8').replace(/\r/g, '').replace(/\x1b\][^\x07]*\x07/g, '').replace(/[☑☐⏺✎⚙⎿⏸]/g, (c) => GLYPHS[c]);
const body = ansiToHtml(raw);
const symbolFont = process.env.SYMBOL_FONT || '/tmp/NotoSansSymbols2-Regular.ttf';
const fontFace = fs.existsSync(symbolFont) ? `@font-face{font-family:'BuddySymbols';src:url('file://${symbolFont}')}` : '';
const html = `<!doctype html><html><head><meta charset="utf-8"><style>
${fontFace}
*{box-sizing:border-box}html,body{margin:0;height:100%;background:radial-gradient(1200px 600px at 20% 0%,#172554 0%,#070b14 55%,#04060b 100%)}
body{display:flex;align-items:center;justify-content:center;font-family:"DejaVu Sans","Liberation Sans",sans-serif}
.window{width:${width - 80}px;max-height:${height - 80}px;background:#0b1220;border:1px solid #26344d;border-radius:16px;box-shadow:0 30px 80px rgba(0,0,0,.55),0 0 0 1px rgba(255,255,255,.03) inset;overflow:hidden}
.bar{height:38px;display:flex;align-items:center;gap:8px;padding:0 16px;background:linear-gradient(180deg,#162033,#101827);border-bottom:1px solid #26344d}
.dot{width:11px;height:11px;border-radius:50%;display:inline-block}.r{background:#ff5f56}.y{background:#ffbd2e}.g{background:#27c93f}
.title{margin-left:8px;color:#9fb0c9;font:600 12px "DejaVu Sans Mono",monospace;letter-spacing:.03em}
pre{margin:0;padding:20px 24px 24px;color:#dbe4f0;font:13.5px/1.5 "DejaVu Sans Mono","BuddySymbols","Liberation Mono",monospace;white-space:pre-wrap;word-break:break-word;overflow:hidden}
.cmd{color:#7dd3fc;border-bottom:1px dashed #26344d;padding-bottom:10px;margin-bottom:14px;font-weight:700}
</style></head><body><div class="window"><div class="bar"><span class="dot r"></span><span class="dot y"></span><span class="dot g"></span><span class="title">${esc(title)}</span></div><pre>${command ? `<div class="cmd">$ ${esc(command)}</div>` : ''}${body}</pre></div></body></html>`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-shot-'));
const file = path.join(dir, 'shot.html');
fs.writeFileSync(file, html);
fs.mkdirSync(path.dirname(out), { recursive: true });
const chrome = process.env.CHROME_BIN || 'chromium';
const r = spawnSync(chrome, [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--allow-file-access-from-files',
  `--window-size=${width},${height}`, '--force-device-scale-factor=1',
  `--screenshot=${path.resolve(out)}`, `file://${file}`,
], { stdio: 'pipe', encoding: 'utf8' });
if (r.status !== 0) {
  console.error(r.stderr || r.stdout || `chromium exited ${r.status}`);
  process.exit(r.status || 1);
}
console.log(`wrote ${out} (${fs.statSync(out).size} bytes)`);
fs.rmSync(dir, { recursive: true, force: true });
