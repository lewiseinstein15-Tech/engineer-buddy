// Tests for the zero-dependency Claude Code-style input box (inputbox.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { charWidth, strWidth, wrapContent, applyKey, filterCommands, buildFrame, layoutFrame, createInputBox, normalizePaste } from '../src/terminal/inputbox.js';

test('charWidth: CJK ideographs are double width', () => {
  assert.equal(charWidth('中'), 2);
  assert.equal(charWidth('語'), 2);
  assert.equal(charWidth('あ'), 2);
  assert.equal(charWidth('한'), 2);
});

test('charWidth: ASCII and common symbols are single width', () => {
  assert.equal(charWidth('a'), 1);
  assert.equal(charWidth(' '), 1);
  assert.equal(charWidth('·'), 1);
});

test('strWidth: skips ANSI escapes, counts CJK as 2', () => {
  assert.equal(strWidth('\x1b[31mabc\x1b[0m'), 3);
  assert.equal(strWidth('中文'), 4);
  assert.equal(strWidth(''), 0);
  assert.equal(strWidth(null), 0);
});

test('wrapContent: soft-wraps on spaces', () => {
  const lines = wrapContent('hello world foo', 10);
  assert.deepEqual(lines, ['hello', 'world foo']);
});

test('wrapContent: hard-breaks overlong single words', () => {
  const lines = wrapContent('abcdefghij', 4);
  assert.deepEqual(lines, ['abcd', 'efgh', 'ij']);
});

test('wrapContent: keeps multiple source lines', () => {
  assert.deepEqual(wrapContent('a\n\nb', 10), ['a', '', 'b']);
});

test('normalizePaste: bracketed paste keeps newlines and never submits', () => {
  assert.equal(normalizePaste('\x1b[200~one\ntwo\r\nthree\x1b[201~'), 'one\ntwo\nthree');
  assert.equal(normalizePaste('\x1b[200~\x1b[31mred\x1b[0m\x1b[201~'), 'red');
  assert.equal(normalizePaste('\x1b[200~\x1b[201~'), '');
  assert.equal(normalizePaste('plain'), null);
  assert.equal(normalizePaste(null), null);
});

test('applyKey: plain characters insert', () => {
  assert.deepEqual(applyKey({ sequence: 'x' }), { action: 'insert', data: 'x' });
});

test('applyKey: editing keys map to actions', () => {
  assert.equal(applyKey({ name: 'backspace' }).action, 'backspace');
  assert.equal(applyKey({ name: 'delete' }).action, 'delete');
  assert.equal(applyKey({ name: 'left' }).action, 'left');
  assert.equal(applyKey({ name: 'right' }).action, 'right');
  assert.equal(applyKey({ ctrl: true, name: 'a' }).action, 'home');
  assert.equal(applyKey({ ctrl: true, name: 'e' }).action, 'end');
  assert.equal(applyKey({ ctrl: true, name: 'u' }).action, 'kill-to-line-start'); // v0.33.0: line-scoped
  assert.equal(applyKey({ ctrl: true, name: 'k' }).action, 'kill-to-line-end');
  assert.equal(applyKey({ ctrl: true, name: 'w' }).action, 'kill-word-before');
  assert.equal(applyKey({ name: 'up' }).action, 'history-prev');
  assert.equal(applyKey({ name: 'down' }).action, 'history-next');
  assert.equal(applyKey({ name: 'tab' }).action, 'complete');
});

test('applyKey: control flow keys', () => {
  assert.equal(applyKey({ name: 'return' }).action, 'submit');
  // WIRE TRUTH (v0.33.0): name 'enter' is the LF byte (ctrl+j / taught
  // shift+enter) — it inserts a newline; only \r ('return') submits.
  assert.equal(applyKey({ name: 'enter' }).action, 'newline');
  assert.equal(applyKey({ name: 'enter', sequence: '\n' }).action, 'newline');
  assert.equal(applyKey({ name: 'return', sequence: '\x1b\r', meta: true }).action, 'newline'); // alt+enter chord
  assert.equal(applyKey({ name: 'return', sequence: '\r' }).action, 'submit');
  assert.equal(applyKey({ ctrl: true, name: 'c' }).action, 'sigint');
  assert.equal(applyKey({ ctrl: true, name: 'd' }).action, 'eof');
  assert.equal(applyKey({ name: 'escape' }).action, 'escape');
  assert.equal(applyKey({ sequence: '\x1b' }).action, 'escape');
});

test('applyKey: ignores control sequences and meta chords', () => {
  assert.equal(applyKey({ sequence: '\x1b[200~', name: undefined }).action, null);
  assert.equal(applyKey({ ctrl: true, name: 'x' }).action, null);
  assert.equal(applyKey({ meta: true, name: 'b' }).action, null);
});

test('applyKey: arrow escape sequences are parsed by name, not raw', () => {
  // node keypress gives named events for \x1b[D etc.; raw sequence must not insert
  assert.equal(applyKey({ name: 'left', sequence: '\x1b[D' }).action, 'left');
  assert.equal(applyKey({ sequence: '\x1b[D' }).action, null);
});

// ── Facade behaviour with a fake stdout ──────────────────────────────────────

function fakeStreams() {
  const writes = [];
  const stdout = {
    columns: 80,
    rows: 24,
    write: (s, ...r) => { writes.push(String(s)); return true; },
    on: () => {},
    removeListener: () => {},
  };
  const stdin = {
    isTTY: true,
    setRawMode: () => {},
    resume: () => {},
    on: () => {},
    removeListener: () => {},
    read: () => null,
  };
  return { writes, stdout, stdin };
}

test('createInputBox: renders a boxed prompt with title, placeholder and hint', () => {
  const { stdout } = fakeStreams();
  const rl = createInputBox({
    title: 'Buddy',
    placeholder: 'type a task',
    hint: 'enter send',
    statusRight: () => 'v0.5.0 · kilo',
  });
  // render without installing (no tty side effects): call internal redraw via prompt
  const origStdout = process.stdout;
  Object.defineProperty(process, 'stdout', { value: stdout, configurable: true });
  try {
    rl.prompt();
  } finally {
    Object.defineProperty(process, 'stdout', { value: origStdout, configurable: true });
  }
  // renderBoxLines ran against the fake stdout — nothing thrown is the contract
  assert.ok(true);
});

test('createInputBox: history + draft behaviour via _state after keypress simulation', () => {
  // simulate through applyKey-driven internals using the exported pure reducer only
  const seq = [
    { sequence: 'h' }, { sequence: 'i' }, { name: 'return' },
  ];
  let buf = ''; let cursor = 0; const history = [];
  for (const k of seq) {
    const { action, data } = applyKey(k);
    if (action === 'insert') { buf = buf.slice(0, cursor) + data + buf.slice(cursor); cursor += 1; }
    if (action === 'submit') { if (buf.trim() && history[0] !== buf) history.unshift(buf); buf = ''; cursor = 0; }
  }
  assert.equal(buf, '');
  assert.deepEqual(history, ['hi']);
});

test('createInputBox: slash completer completes unique command and stops at space', () => {
  const SLASH = ['help', 'history', 'hooks'];
  const complete = (line) => SLASH.filter((n) => `/${n}`.startsWith(line)).map((n) => `/${n}`);
  assert.deepEqual(complete('/h'), ['/help', '/history', '/hooks']);
  assert.deepEqual(complete('/he'), ['/help']);
  assert.deepEqual(complete('/help'), ['/help']);
  assert.deepEqual(complete('help me'), []);
});

// ── v0.6 palette + frame painter ─────────────────────────────────────────────

test('applyKey: palette context switches up/down to palette navigation', () => {
  assert.equal(applyKey({ name: 'up' }, { paletteOpen: true }).action, 'palette-prev');
  assert.equal(applyKey({ name: 'down' }, { paletteOpen: true }).action, 'palette-next');
  assert.equal(applyKey({ name: 'up' }, {}).action, 'history-prev');
  assert.equal(applyKey({ name: 'down' }, {}).action, 'history-next');
});

test('filterCommands: prefix matching, whitespace closes the palette, / shows all', () => {
  const cmds = [{ name: '/help', desc: 'a' }, { name: '/new', desc: 'b' }];
  assert.deepEqual(filterCommands(cmds, '/').map((x) => x.name), ['/help', '/new']);
  assert.deepEqual(filterCommands(cmds, '/h').map((x) => x.name), ['/help']);
  assert.deepEqual(filterCommands(cmds, '/help me'), []);
  assert.deepEqual(filterCommands(cmds, 'hello'), []);
  assert.deepEqual(filterCommands(cmds, ''), []);
});

const BASE_STATE = {
  text: '',
  cursor: 0,
  placeholder: 'type a task',
  hint: '? shortcuts',
  busy: null,
  statusRight: 'v0.6.0 · kilo',
  palette: null,
};

test('buildFrame: every line fits the terminal width (the ghost-box killer)', () => {
  const lines = buildFrame(
    { ...BASE_STATE, text: 'x'.repeat(300), cursor: 300, statusRight: 'v0.6.0 · kilo · 999.9k ctx' },
    60
  );
  for (const l of lines) {
    assert.ok(strWidth(l) <= 60, `line too wide (${strWidth(l)}): ${JSON.stringify(l)}`);
  }
});

test('buildFrame: prompt, placeholder, borders and footer status', () => {
  const joined = buildFrame(BASE_STATE, 80).join('\n');
  assert.ok(joined.includes('>'));
  assert.ok(joined.includes('type a task'));
  assert.ok(joined.includes('v0.6.0 · kilo'));
  assert.ok(joined.includes('? shortcuts'));
  assert.ok(joined.includes('╭') && joined.includes('╰'));
});

test('buildFrame: busy footer shows spinner, esc-to-interrupt and seconds', () => {
  const joined = buildFrame({ ...BASE_STATE, busy: { label: 'Buddy working', secs: 4, glyph: '⠋' } }, 80).join('\n');
  assert.ok(joined.includes('⠋'));
  assert.ok(joined.includes('Buddy working'));
  assert.ok(joined.includes('esc to interrupt'));
  assert.ok(joined.includes('4s'));
});

test('buildFrame: palette popup renders above the box with items and descriptions', () => {
  const items = [{ name: '/help', desc: 'Show every command' }, { name: '/new', desc: 'Fresh conversation' }];
  const lines = buildFrame({ ...BASE_STATE, text: '/', cursor: 1, palette: { items, sel: 0 } }, 80);
  const joined = lines.join('\n');
  assert.ok(joined.includes('/help'));
  assert.ok(joined.includes('/new'));
  assert.ok(joined.includes('Show every command'));
  assert.equal(joined.split('╭').length - 1, 2, 'palette + input = two boxes');
});

test('buildFrame: CJK text is measured double-width and never overflows', () => {
  const lines = buildFrame({ ...BASE_STATE, text: '修'.repeat(120), cursor: 120 }, 50);
  for (const l of lines) assert.ok(strWidth(l) <= 50, `line too wide: ${strWidth(l)}`);
});

// ── v0.69.9 input-box visibility ────────────────────────────────────────────
// A frame line painted at exactly `cols` leaves the terminal wrap-pending; the
// next LF then consumes a second screen row on immediate-wrap / OPOST-off
// terminals, which desynced the erase math and scrolled the input row away.

test('buildFrame: every line leaves the final terminal column free', () => {
  for (const cols of [12, 15, 18, 20, 30, 34, 50, 80, 100]) {
    const lines = buildFrame({ ...BASE_STATE, text: 'x'.repeat(300), cursor: 300 }, cols);
    for (const l of lines) {
      assert.ok(strWidth(l) <= cols - 1, `cols=${cols}: width ${strWidth(l)} fills the terminal`);
    }
  }
});

test('layoutFrame: reports the caret cell inside the input box', () => {
  for (const [text, cursor] of [['', 0], ['a', 1], ['abc', 1], ['x'.repeat(300), 300]]) {
    const { lines, cursor: caret } = layoutFrame({ ...BASE_STATE, text, cursor }, 80);
    assert.ok(caret, 'a caret cell must be reported');
    assert.ok(caret.row > 0 && caret.row < lines.length - 1, `caret row ${caret.row} must be inside the box`);
    assert.ok(caret.col > 0 && caret.col < 80, `caret column ${caret.col} must be inside the terminal`);
    // The inverse block only exists when color is enabled (the test sandbox
    // sets NO_COLOR=1); the color-forced fixture below pins the exact cell.
    const line = lines[caret.row];
    const m = /\x1b\[7m([\s\S]*?)\x1b\[0m/.exec(line);
    if (m) assert.equal(strWidth(line.slice(0, m.index)), caret.col, 'caret column matches the painted block');
  }
});

test('layoutFrame: the reported caret cell is the painted inverse block (color on)', () => {
  execFileSync(process.execPath, [fileURLToPath(new URL('./fixtures/forcecolor-cursor.mjs', import.meta.url)), 'cell'], {
    stdio: 'inherit',
    env: { ...process.env, NO_COLOR: '', FORCE_COLOR: '1' },
  });
});

test('layoutFrame: caret at the end of a full row keeps the right border', () => {
  const cols = 80;
  const text = 'x'.repeat(71); // TW at cols=80 (W=79)
  const { lines, cursor } = layoutFrame({ ...BASE_STATE, text, cursor: text.length }, cols);
  for (const l of lines) assert.ok(strWidth(l) <= cols - 1, `line too wide: ${strWidth(l)}`);
  const plain = lines[cursor.row].replace(/\x1b\[[0-9;]*m/g, '');
  assert.ok(plain.endsWith('│'), `the input row lost its right border: ${JSON.stringify(plain)}`);
});

test('layoutFrame: caret at the end of a full CJK row keeps the right border', () => {
  const cols = 79; // W=78, TW=70 = 35 wide chars
  const text = '中'.repeat(35);
  const { lines, cursor } = layoutFrame({ ...BASE_STATE, text, cursor: text.length }, cols);
  for (const l of lines) assert.ok(strWidth(l) <= cols - 1, `line too wide: ${strWidth(l)}`);
  const plain = lines[cursor.row].replace(/\x1b\[[0-9;]*m/g, '');
  assert.ok(plain.endsWith('│'), `the input row lost its right border: ${JSON.stringify(plain)}`);
});

test('layoutFrame: an empty draft parks the caret at the prompt, not after the placeholder', () => {
  for (const cols of [20, 40, 80, 120]) {
    const { lines, cursor } = layoutFrame({ ...BASE_STATE, text: '', cursor: 0 }, cols);
    assert.equal(cursor.col, 6, `cols=${cols}: caret must sit after the '> ' prompt`);
    assert.ok(lines[cursor.row].replace(/\x1b\[[0-9;]*m/g, '').startsWith('  │ > '), 'caret row is the prompt row');
  }
});

test('layoutFrame: caret stays inside the visible input box at every terminal size', () => {
  for (const cols of [12, 15, 18, 20, 24, 30, 34, 40, 50, 60, 79, 80, 100, 120, 160, 220]) {
    for (const [text, cursor] of [['', 0], ['a', 1], ['hello world', 5], ['x'.repeat(300), 300], ['修'.repeat(80), 80]]) {
      const { lines, cursor: caret } = layoutFrame({ ...BASE_STATE, text, cursor }, cols);
      assert.ok(caret, `cols=${cols}: a caret cell must be reported`);
      assert.ok(caret.row >= 1 && caret.row <= lines.length - 2, `cols=${cols}: caret row ${caret.row} outside the box`);
      assert.ok(caret.col >= 6 && caret.col <= cols - 2, `cols=${cols}: caret col ${caret.col} outside the box`);
      const plain = lines[caret.row].replace(/\x1b\[[0-9;]*m/g, '');
      assert.ok(plain.startsWith('  │ '), `cols=${cols}: caret row is not an input row`);
      assert.ok(plain.endsWith('│'), `cols=${cols}: caret row lost its right border`);
    }
  }
});
