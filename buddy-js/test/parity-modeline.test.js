// parity-modeline.test.js — a modeline excuses a Rattle mismatch only when it
// names the language Linguist actually reported.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { modelineLanguage, classifyMismatch } from '../scripts/linguist-parity-lib.mjs';

test('modeline: a genuine LLVM C++ header explains Linguist C++ vs Buddy Rattle', () => {
  const head = '//===-- expand/fills.rt -*- C++ -*-===//';
  assert.equal(modelineLanguage(head), 'C++');
  assert.deepEqual(classifyMismatch({ actual: 'C++', mine: 'Rattle', head }), {
    mismatch: true,
    modeline: true,
    declared: 'C++',
  });
});

test('modeline: names are compared case-insensitively and support mode:', () => {
  assert.equal(modelineLanguage('// -*- c++ -*-'), 'c++');
  assert.equal(classifyMismatch({ actual: 'C++', mine: 'Rattle', head: '// -*- c++ -*-' }).modeline, true);
  const withOptions = '/* -*- mode: C++ ; tab-width: 4 -*- */';
  assert.equal(modelineLanguage(withOptions), 'C++');
  assert.equal(classifyMismatch({ actual: 'C++', mine: 'Rattle', head: withOptions }).modeline, true);
});

test('modeline: a mismatch the modeline does not explain stays unexplained', () => {
  // Linguist says Rattle while Buddy says nil: a C++ modeline cannot explain that.
  const head = '// -*- C++ -*-';
  assert.deepEqual(classifyMismatch({ actual: 'Rattle', mine: 'nil', head }), {
    mismatch: true,
    modeline: false,
    declared: 'C++',
  });
  // Modeline names a different language from Linguist's verdict.
  assert.equal(classifyMismatch({ actual: 'C++', mine: 'Rattle', head: '// -*- Ruby -*-' }).modeline, false);
});

test('modeline: a modeline-bearing file without a mismatch is not classified', () => {
  const verdict = classifyMismatch({ actual: 'Rattle', mine: 'Rattle', head: '// -*- C++ -*-' });
  assert.equal(verdict.mismatch, false);
  assert.equal(verdict.modeline, false);
});

test('modeline: a modeline naming Rattle does not excuse Buddy missing Rattle', () => {
  // Linguist's modeline strategy would answer Rattle; Buddy has no modeline
  // strategy, so this stays a real detection gap rather than an exemption.
  assert.deepEqual(classifyMismatch({ actual: 'Rattle', mine: null, head: '// -*- Rattle -*-' }), {
    mismatch: true,
    modeline: false,
    declared: 'Rattle',
  });
});

test('modeline: malformed or absent modelines never explain anything', () => {
  for (const head of ['// -*- -*-', '// -*-   -*-', '// -*- mode: -*-', '// no modeline here', '']) {
    assert.equal(modelineLanguage(head), null, JSON.stringify(head));
    const verdict = classifyMismatch({ actual: 'C++', mine: 'Rattle', head });
    assert.equal(verdict.mismatch, true);
    assert.equal(verdict.modeline, false, JSON.stringify(head));
  }
});
