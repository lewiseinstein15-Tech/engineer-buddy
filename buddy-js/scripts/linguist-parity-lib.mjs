// linguist-parity-lib.mjs — pure helpers for the .rt parity checker and its tests.
//
// A mismatch is only "explained by a modeline" when the modeline names the
// language Linguist actually reported, and that language is not Rattle. Any
// other disagreement on a modeline-bearing file stays unexplained.

// Emacs modelines look like `-*- C++ -*-` or `-*- mode: C++ ; tab-width: 4 -*-`.
const MODELINE = /-\*-\s*(?:mode:\s*)?([^*\n;]+?)\s*(?:;[^*\n]*)?-\*-/;

/** Language declared by an Emacs-style modeline in the given text, or null. */
export function modelineLanguage(head) {
  const match = MODELINE.exec(String(head ?? ''));
  if (!match) return null;
  const name = match[1].trim();
  return name || null;
}

/**
 * Compare Rattle identity and attribute a mismatch to a modeline only when the
 * declared language matches Linguist's verdict. Returns
 * `{ mismatch, modeline, declared }`.
 */
export function classifyMismatch({ actual, mine, head }) {
  const mismatch = (actual === 'Rattle') !== (mine === 'Rattle');
  const declared = mismatch ? modelineLanguage(head) : null;
  const explains = Boolean(declared)
    && actual !== 'Rattle'
    && String(declared).toLowerCase() === String(actual).toLowerCase();
  return { mismatch, modeline: mismatch && explains, declared };
}
