// statusline.test.js — template + script modes (v0.78.0).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  renderStatusline,
  statuslineScript,
  sanitizeStatuslineOutput,
  runStatuslineScript,
  renderStatuslineAsync,
} from '../src/terminal/repl.js';

test('statusline: template placeholders and empty values', () => {
  assert.equal(renderStatusline('{branch} · {gateway} · {ctx}', { branch: 'main', gateway: 'kilo', ctx: '12k' }), 'main · kilo · 12k');
  assert.equal(renderStatusline('{branch} {missing}', { branch: 'main' }), 'main');
  assert.equal(renderStatusline('', {}), '');
});

test('statusline: script mode is explicit and parsed', () => {
  assert.equal(statuslineScript('script: git branch --show-current'), 'git branch --show-current');
  assert.equal(statuslineScript('script:   '), null);
  assert.equal(statuslineScript('{branch}'), null);
});

test('statusline: script output is one clean bounded line', () => {
  assert.equal(sanitizeStatuslineOutput('\x1b[31mmain\x1b[0m\nsecond\n'), 'main');
  assert.equal(sanitizeStatuslineOutput('\x1b]0;title\x07clean'), 'clean');
  assert.ok(sanitizeStatuslineOutput('x'.repeat(300)).length <= 160);
});

test('statusline: script runs with a clean env and a timeout', () => {
  let seen = null;
  const out = runStatuslineScript('git branch --show-current', { branch: 'main', gateway: 'kilo' }, {
    root: '/tmp',
    runner: (cmd, args, opts) => {
      seen = { cmd, args, opts };
      return { status: 0, stdout: '  main  \n' };
    },
  });
  assert.equal(out, 'main');
  const win = process.platform === 'win32';
  assert.equal(seen.cmd, win ? (process.env.ComSpec || 'cmd.exe') : '/bin/sh');
  assert.deepEqual(seen.args, win ? ['/d', '/s', '/c', 'git branch --show-current'] : ['-c', 'git branch --show-current']);
  assert.equal(seen.opts.timeout, 2000);
  assert.equal(seen.opts.env.BUDDY_BRANCH, 'main');
  assert.equal(seen.opts.env.BUDDY_GATEWAY, 'kilo');
  assert.equal(seen.opts.env.NO_COLOR, '1');
});

test('statusline: failures stay quiet, async entry picks the mode', async () => {
  const fail = runStatuslineScript('false', {}, { runner: () => ({ status: 2, stdout: 'nope' }) });
  assert.equal(fail, '');
  assert.equal(await renderStatuslineAsync('{branch}', { branch: 'main' }), 'main');
  assert.equal(await renderStatuslineAsync('script: echo hi', {}, { runner: () => ({ status: 0, stdout: 'hi' }) }), 'hi');
});
