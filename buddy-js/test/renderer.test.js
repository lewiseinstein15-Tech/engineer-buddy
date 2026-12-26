// Tests for renderer.js — the mini-Ink static/dynamic region renderer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRenderer } from '../src/terminal/renderer.js';
import { rowCount } from '../src/terminal/text.js';

function fakeOut() {
  const writes = [];
  return {
    columns: 80,
    writes,
    write(s) { writes.push(String(s)); return true; },
    on() {},
    removeListener() {},
  };
}

test('rowCount: wrap-aware, CJK-aware screen-row counting', () => {
  assert.equal(rowCount('hello', 80), 1);
  assert.equal(rowCount('x'.repeat(80), 80), 1);   // exactly full width = 1 row (deferred wrap)
  assert.equal(rowCount('x'.repeat(80), 80, { exactWraps: true }), 2); // reflow counts the pending wrap
  assert.equal(rowCount('x'.repeat(81), 80), 2);
  assert.equal(rowCount('a\nb', 80), 2);
  assert.equal(rowCount('中'.repeat(45), 80), 2);   // 90 visual columns
  assert.equal(rowCount('', 80), 1);
});

test('renderer: first render writes the frame with no erase', () => {
  const out = fakeOut();
  const r = createRenderer({ out, frame: () => ['one', 'two'] });
  r.render();
  // Explicit CRLF + a leading CR: the frame never relies on ONLCR.
  assert.equal(out.writes.join(''), '\rone\r\ntwo');
  assert.equal(r.rows, 2);
});

test('renderer: second render erases exactly the previous frame rows first (v0.64: ONE write, and an unchanged frame paints nothing)', () => {
  const out = fakeOut();
  let lines = ['a', 'b', 'c'];
  const r = createRenderer({ out, frame: () => lines });
  r.render();
  // v0.64.0 contract: an UNCHANGED frame costs zero bytes (the spinner tick of
  // a static box no longer repaints the region 8×/second — the blink fix).
  r.render();
  assert.equal(out.writes.length, 1, 'unchanged frame → no write at all');
  // a CHANGED frame repaints: erase of exactly the previous rows + new frame, ONE write
  lines = ['a', 'b', 'c!'];
  r.render();
  const seq = out.writes[1];
  assert.ok(seq.startsWith('\r\x1b[2A\x1b[J'), `got: ${JSON.stringify(seq)}`);
  assert.ok(seq.endsWith('a\r\nb\r\nc!'));
  assert.equal(r.rows, 3);
});

test('renderer: print goes above the frame and re-anchors the frame below', () => {
  const out = fakeOut();
  const r = createRenderer({ out, frame: () => ['box'] });
  r.render();
  const before = out.writes.length;
  r.print('hello\n');
  const seq = out.writes.slice(before).join('');
  assert.ok(seq.startsWith('\r\x1b[J'), 'print must erase the frame first');
  assert.ok(seq.includes('hello\n'));
  assert.ok(seq.endsWith('box'), 'frame must be re-anchored after static content');
});

test('renderer: partial lines are held until a newline arrives', () => {
  const out = fakeOut();
  const r = createRenderer({ out, frame: () => ['box'] });
  r.render();
  const before = out.writes.length;
  r.print('half');
  assert.equal(out.writes.length, before, 'partial line must not touch the screen');
  r.print(' line\n');
  const seq = out.writes.slice(before).join('');
  assert.ok(seq.includes('half line\n'));
});

test('renderer: close erases the frame and restores the cursor; renders after are no-ops', () => {
  const out = fakeOut();
  const r = createRenderer({ out, frame: () => ['box'] });
  r.render();
  r.close();
  assert.ok(out.writes.join('').endsWith('\x1b[?25h'));
  const n = out.writes.length;
  r.render();
  r.print('ignored\n');
  assert.equal(out.writes.length, n);
});

test('renderer: erase math matches wrapped multi-row frames (v0.64: coalesced into ONE write)', () => {
  const out = fakeOut();
  const long = 'y'.repeat(200); // 3 rows at 80 cols
  let tail = 'z'.repeat(90); // 2 rows
  const r = createRenderer({ out, frame: () => [long, tail] }); // 3 + 2 = 5 rows
  r.render();
  assert.equal(r.rows, 5);
  tail += '!'; // change → repaint
  r.render();
  assert.equal(out.writes.length, 2, 'repaint is exactly one write (no blank flash between erase and frame)');
  const seq = out.writes[1];
  assert.ok(seq.startsWith('\r\x1b[4A\x1b[J'), `got: ${JSON.stringify(seq)}`);
  assert.ok(seq.endsWith(long + '\r\n' + tail), 'the frame rides the same write as the erase');
});

test('renderer: parks the hardware cursor on the caret cell and erases from there', () => {
  const out = fakeOut();
  let lines = ['box', '> ab', 'hint'];
  const r = createRenderer({ out, frame: () => ({ lines, cursor: { row: 1, col: 4 } }) });
  r.render();
  // rows=3, caret row=1 → up 1, then absolute column 5 (1-based)
  assert.ok(out.writes[0].endsWith('\x1b[1A\x1b[5G'), `got: ${JSON.stringify(out.writes[0])}`);
  r.render(); // unchanged → no bytes
  assert.equal(out.writes.length, 1);
  // A repaint must erase from the caret row, not from the bottom row.
  lines = ['box', '> abc', 'hint'];
  r.render();
  const seq = out.writes[out.writes.length - 1];
  assert.ok(seq.startsWith('\r\x1b[1A\x1b[J'), `erase must start at the caret row: ${JSON.stringify(seq)}`);
});

test('renderer: real cursor is shown at the caret and hidden for modal frames', () => {
  const out = fakeOut();
  let spec = { lines: ['box', '> ab', 'hint'], cursor: { row: 1, col: 4 } };
  const r = createRenderer({ out, cursorVisibility: true, frame: () => spec });
  r.render();
  assert.ok(out.writes[0].endsWith('\x1b[?25h'), 'the caret frame shows the real cursor');
  spec = { lines: ['panel'], cursor: null };
  r.render();
  assert.ok(out.writes[out.writes.length - 1].endsWith('\x1b[?25l'), 'a modal frame hides it');
});

test('renderer: resize forces a repaint even when the frame text is unchanged', () => {
  const out = fakeOut();
  const r = createRenderer({ out, frame: () => ['box', '> x'] });
  r.render();
  r.render(); // unchanged → skipped
  assert.equal(out.writes.length, 1);
  r.resize();
  assert.equal(out.writes.length, 2, 'resize must repaint the unchanged frame');
  assert.ok(out.writes[1].endsWith('box\r\n> x'));
});

test('renderer: a width shrink erases the reflowed old frame, not the old row count', () => {
  const out = fakeOut();
  out.columns = 100;
  out.rows = 30;
  const wide = 'x'.repeat(98);
  const r = createRenderer({
    out,
    cursorVisibility: true,
    frame: () => ({ lines: [`╭${wide}╮`, `│ ${wide.slice(2)} │`, `╰${wide}╯`], cursor: { row: 1, col: 5 } }),
  });
  r.render();
  assert.equal(r.rows, 3);
  out.columns = 80; // the terminal reflows each 100-col line to 2 rows
  r.resize();
  const seq = out.writes[out.writes.length - 1];
  // caret row after reflow = 2 (top border wraps to 2 rows) → up 2 erases from row 0
  assert.ok(seq.startsWith('\r\x1b[2A\x1b[J'), `got: ${JSON.stringify(seq.slice(0, 40))}`);
  assert.equal(r.rows, 6, 'the reflowed frame is 6 rows at 80 cols');
});

test('renderer: a width shrink paints a shorter frame at the bottom of the reflowed region', () => {
  const out = fakeOut();
  out.columns = 100;
  out.rows = 30;
  const wide = 'x'.repeat(98);
  const r = createRenderer({
    out,
    frame: () => (out.columns >= 100
      ? [`╭${wide}╮`, `│ ${wide.slice(2)} │`, `╰${wide}╯`]
      : ['short', '> x']),
  });
  r.render();
  out.columns = 80; // old frame reflows to 6 rows; new frame is 2
  r.resize();
  const seq = out.writes[out.writes.length - 1];
  assert.match(seq, /\x1b\[4B/, 'paint must move down to the bottom of the old region');
  assert.ok(seq.endsWith('short\r\n> x'), `got: ${JSON.stringify(seq)}`);
  assert.equal(r.rows, 2);
});

test('renderer: shrinking both axes anchors the erase at the bottom of the new screen', () => {
  const out = fakeOut();
  out.columns = 120;
  out.rows = 40;
  const wide = 'y'.repeat(98);
  const r = createRenderer({
    out,
    frame: () => ({ lines: [`╭${wide}╮`, `│ ${wide.slice(2)} │`, `╰${wide}╯`], cursor: { row: 1, col: 5 } }),
  });
  r.render();
  out.columns = 80;
  out.rows = 20;
  r.resize();
  const seq = out.writes[out.writes.length - 1];
  assert.match(seq, /^\x1b\[\d+;1H\x1b\[J/, 'both-axis shrink uses an absolute bottom anchor');
  const anchor = Number(/^\x1b\[(\d+);1H/.exec(seq)[1]);
  assert.ok(anchor >= 1 && anchor <= 20, `anchor ${anchor} must be on screen`);
  assert.equal(r.rows, 6);
});
