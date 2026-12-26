// renderer.js — mini-Ink: the Claude Code / Ink rendering model, zero deps.
//
// How Claude Code's terminal UI actually works (and what v0.5.x got wrong):
//
//   1. The terminal is split into two regions.
//        STATIC  — messages, tool cards, replies. Printed ONCE above the
//                  dynamic region, they scroll into scrollback and are
//                  never touched again.
//        DYNAMIC — the bottom block (input box + status footer). Redrawn
//                  IN PLACE: cursor up exactly as many SCREEN ROWS as the
//                  previous frame occupied, erase down, write new frame.
//
//   2. There is exactly ONE writer. Application code never writes to the
//      terminal directly — every print goes through print(), which erases
//      the frame, writes the content, and re-anchors the frame below it.
//      Two writers racing for the cursor is what corrupted the v0.5.x box.
//
//   3. Height is measured in wrapped SCREEN ROWS, not logical lines. A
//      100-char line on an 80-col terminal is 2 rows. CJK is 2 columns.
//      Under-counting rows is what left ghost boxes behind.
//
// Frames are rebuilt from state on every change (the React/Ink model):
// cheap because a frame is ~6 lines, and correct because nothing is ever
// incrementally patched.
//
// v0.64.0 — THE BLINKING TYPE BOX: render() used to emit erase and frame as
// SEPARATE write() syscalls (three for erase: \r, cursor-up, erase-down).
// The busy spinner repaints at 8 fps, so every 120ms the terminal received
// [blank region] → [frame] as distinct reads — and a terminal (or an SSH
// link, or a loaded machine) that draws what it gets BLINKS the box. The
// fix is the standard Ink discipline: each repaint is ONE write containing
// erase + frame back to back, so the terminal never sees the erased
// intermediate state — plus a skip when the frame text is unchanged, so a
// state churn that paints the same frame costs zero bytes at all.

import { rowCount, strWidth } from './text.js';

export function createRenderer({ out, frame = null, onPrint = null, cursorVisibility = false } = {}) {
  let frameRows = 0;    // screen rows currently occupied by the dynamic frame
  let cursorRow = 0;    // screen row (from the frame top) the hardware cursor sits on
  let closed = false;
  let pending = '';     // partial line held until a newline arrives
  let lastFrame = null; // last frame text actually painted (skip identical repaints)
  let lastCursor = null; // caret signature, so a caret-only change still repaints
  let termRows = 0;      // terminal height at the last paint (resize detection)
  let termCols = 0;      // terminal width at the last paint
  let resizeAnchor = 0;  // absolute row to erase from after a reflowing resize

  const cols = () => Math.max(12, (out.columns ?? process.stdout?.columns) || 80);
  const rowsOf = () => Math.max(0, Number(out.rows ?? process.stdout?.rows) || 0);

  // Frame lines are joined with an explicit CRLF. Relying on the terminal's
  // ONLCR translation made the frame depend on output post-processing; with
  // OPOST off (some raw-mode PTYs) every LF left the cursor in the previous
  // column, so the box staircased. The CR is zero-width (text.js), so the
  // screen-row math below still sees one row per line.
  const joinFrame = (lines) => lines.join('\r\n');

  /** The frame callback may return string[] (legacy) or { lines, cursor }. */
  function nextFrame() {
    const spec = typeof frame === 'function' ? frame(cols()) : null;
    if (Array.isArray(spec)) return { lines: spec, cursor: null };
    if (spec && Array.isArray(spec.lines)) return { lines: spec.lines, cursor: spec.cursor || null };
    return { lines: [], cursor: null };
  }

  /** The erase sequence for the CURRENT frame, starting at the real cursor. */
  function eraseSeq() {
    if (frameRows <= 0) return '';
    if (resizeAnchor > 0) {
      // A shrink in BOTH axes can clamp the hardware cursor to the bottom, so
      // its old caret offset no longer identifies the reflowed frame top.
      // Anchor to the bottom `frameRows` rows instead: that is exactly where
      // the reflowed frame is after the terminal scrolls.
      const row = resizeAnchor;
      resizeAnchor = 0;
      return `\x1b[${row};1H\x1b[J`;
    }
    let s = '\r';                                           // column 1
    if (cursorRow > 0) s += `\x1b[${cursorRow}A`;           // up to frame top
    s += '\x1b[J';                                          // erase down
    return s;
  }

  /** Move the hardware cursor from the frame's last row to the caret cell. */
  function cursorSeq(cursor, rows) {
    if (!cursor) return '';
    const row = Math.max(0, Math.min(Number(cursor.row) || 0, rows - 1));
    const col = Math.max(0, Number(cursor.col) || 0);
    const up = Math.max(0, rows - 1 - row);
    let s = up > 0 ? `\x1b[${up}A` : '';
    s += `\x1b[${col + 1}G`;                                // absolute column
    return s;
  }

  // The inverse block is the only caret when color is on, but it disappears
  // with NO_COLOR — show the real cursor on the caret then, and hide it for
  // modal panels (viewer/rewind) that have no input caret.
  const visSeq = (cursor) => (cursorVisibility ? (cursor ? '\x1b[?25h' : '\x1b[?25l') : '');

  function resetFrameState() {
    frameRows = 0;
    cursorRow = 0;
    lastFrame = null;
    lastCursor = null;
  }

  /** Re-render the dynamic region in place (state changed). ONE write.
   *  `anchorBottom` is used after a width-only resize: the terminal reflowed
   *  the old frame into a taller region, but the new frame is shorter. Move
   *  down before painting so the composer stays at the bottom of that region
   *  instead of jumping to its top with blank rows underneath. */
  function render(force = false, anchorBottom = 0) {
    if (closed || typeof frame !== 'function') return;
    const { lines, cursor } = nextFrame();
    if (lines.length === 0) {
      // frame vanished (empty box) — erase what is on screen, paint nothing
      if (frameRows > 0) out.write(eraseSeq() + visSeq(null));
      resetFrameState();
      return;
    }
    const text = joinFrame(lines);
    const cursorKey = cursor ? `${cursor.row},${cursor.col}` : 'none';
    if (!force && text === lastFrame && cursorKey === lastCursor && frameRows > 0) return; // identical frame — zero bytes
    const rows = rowCount(text, cols());
    const move = cursorSeq(cursor, rows);
    const down = anchorBottom > 0 ? `\x1b[${Math.floor(anchorBottom)}B` : '';
    // No previous frame: still anchor at column 0 — the preceding print may
    // have ended with LF alone on an OPOST-off terminal.
    out.write((frameRows > 0 ? eraseSeq() : '\r') + down + text + move + visSeq(cursor)); // ONE write: the terminal never sees the blank
    frameRows = rows;
    cursorRow = cursor ? Math.max(0, Math.min(Number(cursor.row) || 0, rows - 1)) : rows - 1;
    lastFrame = text;
    lastCursor = cursorKey;
    termRows = rowsOf();
    termCols = cols();
  }

  /** Static content: printed above the frame, which is re-anchored below.
   *  onPrint (v0.31.0) sees the exact flushed text — the ctrl+r transcript
   *  captures every scrollback byte through this single choke point. */
  function print(chunk) {
    if (closed) return;
    pending += String(chunk ?? '');
    if (!pending.includes('\n')) return; // hold partial lines until newline
    const text = pending;
    pending = '';
    try { onPrint?.(text); } catch { /* capture is best-effort */ }
    // ONE write: erase + static content + re-anchored frame. Separating these
    // into three writes made every printed line blink the whole bottom block.
    let buf = frameRows > 0 ? eraseSeq() : '';
    resetFrameState();
    buf += text.endsWith('\n') ? text : text + '\n';
    if (typeof frame === 'function') {
      const { lines, cursor } = nextFrame();
      if (lines.length > 0) {
        const t = joinFrame(lines);
        const rows = rowCount(t, cols());
        buf += '\r' + t + cursorSeq(cursor, rows) + visSeq(cursor); // re-anchor at column 0
        frameRows = rows;
        cursorRow = cursor ? Math.max(0, Math.min(Number(cursor.row) || 0, rows - 1)) : rows - 1;
        lastFrame = t;
        lastCursor = cursor ? `${cursor.row},${cursor.col}` : 'none';
      }
    }
    out.write(buf);
    termRows = rowsOf();
    termCols = cols();
  }

  /** Erase the frame but remember nothing (screen clear, etc.). */
  function clear() {
    if (closed) return;
    if (frameRows > 0) out.write(eraseSeq());
    resetFrameState();
    pending = '';
  }

  /**
   * The terminal reflows the OLD frame to the NEW width before it emits
   * `resize`. Its height and the caret's row are therefore functions of
   * `lastFrame` at `cols()`, not of the old `frameRows`/`cursorRow`. Erasing
   * with the old numbers left the reflowed top border behind (the ghost box
   * seen after shrinking the width). Recompute both, then let render(true)
   * erase from the reflowed caret row.
   */
  function reflowedFrameState(widthShrank = false) {
    const nextCols = cols();
    if (!lastFrame) return { rows: frameRows, caret: cursorRow };
    const rows = rowCount(lastFrame, nextCols, { exactWraps: widthShrank });
    if (!lastCursor) return { rows, caret: Math.max(0, rows - 1) };
    const [oldRow, oldCol] = String(lastCursor).split(',').map(Number);
    const lines = lastFrame.split('\r\n');
    const caretLine = Math.max(0, Math.min(Number(oldRow) || 0, lines.length - 1));
    const before = caretLine > 0 ? rowCount(lines.slice(0, caretLine).join('\r\n'), nextCols, { exactWraps: widthShrank }) : 0;
    const width = strWidth(lines[caretLine] || '');
    const col = Math.max(0, Math.min(Number(oldCol) || 0, Math.max(0, width - 1)));
    const lineRows = Math.max(1, Math.ceil(width / Math.max(1, nextCols)));
    const within = Math.min(Math.floor(col / Math.max(1, nextCols)), lineRows - 1);
    return { rows, caret: Math.max(0, Math.min(before + within, rows - 1)) };
  }

  /** A resize invalidates the row model — erase and repaint even if unchanged. */
  function resize() {
    if (closed || typeof frame !== 'function') return;
    const nextCols = cols();
    const nextRows = rowsOf();
    const widthShrank = termCols > 0 && nextCols < termCols;
    const heightShrank = termRows > 0 && nextRows > 0 && nextRows < termRows;
    let anchorBottom = 0;
    if (frameRows > 0 && lastFrame) {
      const reflowed = reflowedFrameState(widthShrank);
      frameRows = reflowed.rows;
      cursorRow = reflowed.caret;
      // Shrinking both axes both reflows the frame (taller) and can clamp the
      // caret to the bottom. Anchor the erase to the bottom `frameRows` rows.
      if (widthShrank && heightShrank) {
        resizeAnchor = Math.max(1, nextRows - reflowed.rows + 1);
      } else if (widthShrank) {
        // Width-only reflow can make the OLD frame taller than the new one.
        // Erase the old region, then paint the shorter frame at its bottom.
        const spec = nextFrame();
        const newRows = spec.lines.length ? rowCount(joinFrame(spec.lines), nextCols) : 0;
        anchorBottom = Math.max(0, reflowed.rows - newRows);
      }
    }
    render(true, anchorBottom);
    termRows = nextRows;
    termCols = nextCols;
  }

  /** Leave the TUI: erase frame, restore the terminal cursor. */
  function close() {
    if (closed) return;
    closed = true;
    pending = '';
    if (frameRows > 0) out.write(eraseSeq());
    resetFrameState();
    out.write('\x1b[?25h');
  }

  return {
    render,
    print,
    clear,
    resize,
    close,
    get rows() { return frameRows; },
  };
}
