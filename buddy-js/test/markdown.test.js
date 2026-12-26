import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown, mdTitle } from '../src/terminal/markdown.js';
import { strWidth } from '../src/terminal/text.js';

test('markdown: headings render as text (identity palette by default)', () => {
  const out = renderMarkdown('## A Heading\n\nbody text');
  assert.match(out, /A Heading/);
  assert.match(out, /body text/);
});

test('markdown: inline code is preserved', () => {
  const out = renderMarkdown('run `npm test` now');
  assert.match(out, /npm test/);
  assert.match(out, /run .* now/);
});

test('markdown: bold markers are stripped in plain mode', () => {
  const out = renderMarkdown('this is **important** stuff');
  assert.ok(!out.includes('**'));
  assert.match(out, /important/);
});

test('markdown: bullets become • items', () => {
  const out = renderMarkdown('- first\n- second\n* third');
  assert.match(out, /• first/);
  assert.match(out, /• second/);
  assert.match(out, /• third/);
});

test('markdown: fenced code blocks are framed and kept verbatim', () => {
  const out = renderMarkdown('```js\nconst x = 1;\n```');
  assert.match(out, /const x = 1;/);
  assert.match(out, /┌/);
  assert.match(out, /└/);
});

test('markdown: unclosed fence does not lose content', () => {
  const out = renderMarkdown('```\nconst y = 2;');
  assert.match(out, /const y = 2;/);
  assert.match(out, /└/);
});

test('markdown: links become text + url', () => {
  const out = renderMarkdown('see [docs](https://example.com/x) here');
  assert.match(out, /docs/);
  assert.match(out, /https:\/\/example.com\/x/);
});

test('markdown: links keep balanced parentheses (web citations)', () => {
  const out = renderMarkdown('see [Wiki](https://en.wikipedia.org/wiki/Foo_(bar))');
  assert.match(out, /Wiki/);
  assert.match(out, /https:\/\/en\.wikipedia\.org\/wiki\/Foo_\(bar\)/);
});

test('markdown: numbered lists keep their numbers', () => {
  const out = renderMarkdown('1. one\n2) two');
  assert.match(out, /1\. one/);
  assert.match(out, /2\. two/);
});

test('markdown: quotes are piped', () => {
  const out = renderMarkdown('> quoted wisdom');
  assert.match(out, /quoted wisdom/);
});

test('mdTitle: picks the heading, strips markers, caps length', () => {
  assert.equal(mdTitle('## Fix the login bug\n\nbody'), 'Fix the login bug');
  assert.equal(mdTitle('plain **first** line'), 'plain first line');
  const long = mdTitle('x'.repeat(200));
  assert.ok(long.length <= 80 && long.endsWith('…'));
});

// ── Tables (v0.70) ──────────────────────────────────────────────────────────

const TABLE = [
  '| Area | Concrete additions |',
  '|------|--------------------|',
  '| Code intelligence | Better LSP coverage (add typescript-language-server, pylsp, gopls) and a project-wide symbol index for faster symbol_search/impact. |',
  '| Test integration | Run a single test by name. |',
].join('\n');

test('markdown tables: render as a box, never as raw pipe rows', () => {
  const out = renderMarkdown(TABLE, { width: 80 });
  assert.match(out, /┌/);
  assert.match(out, /│ Area/);
  assert.match(out, /Code intelligence/);
  assert.ok(!out.includes('|------|'), 'separator row must not survive as text');
  assert.ok(!/^\s*\|/m.test(out), 'no raw pipe row should remain');
});

test('markdown tables: every line fits the terminal width at 40/80/120', () => {
  for (const width of [40, 80, 120]) {
    const out = renderMarkdown(TABLE, { width });
    for (const line of out.split('\n')) {
      assert.ok(strWidth(line) <= width, `width ${width}: ${JSON.stringify(line)} (${strWidth(line)})`);
    }
  }
});

test('markdown tables: CJK cells and long unbroken words stay inside the box', () => {
  const md = [
    '| 项目 | Result |',
    '|:---|---:|',
    '| 代码智能 | supercalifragilisticexpialidocious-without-any-spaces |',
  ].join('\n');
  const out = renderMarkdown(md, { width: 44 });
  assert.match(out, /项目/);
  assert.match(out, /代码智能/);
  for (const line of out.split('\n')) assert.ok(strWidth(line) <= 44, JSON.stringify(line));
});

test('markdown tables: alignment and escaped pipes are honored', () => {
  const md = ['| left | right | center |', '|:---| ---: |:---:|', '| a \\| b | 12 | x |'].join('\n');
  const out = renderMarkdown(md, { width: 80 });
  assert.match(out, /a \| b/);
  assert.match(out, /12/);
  assert.match(out, /x/);
});

test('markdown tables: too many columns fall back to readable vertical cards', () => {
  const md = [
    '| a | b | c | d | e | f | g |',
    '|---|---|---|---|---|---|---|',
    '| 1 | 2 | 3 | 4 | 5 | 6 | 7 |',
  ].join('\n');
  const out = renderMarkdown(md, { width: 40 });
  assert.match(out, /a: 1/);
  assert.ok(!out.includes('| a |'), 'fallback must not print the raw header row');
});
