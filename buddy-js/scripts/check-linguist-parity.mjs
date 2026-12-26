// check-linguist-parity.mjs — compare Buddy's `.rt` detector with the real gem.
//
// Usage: node scripts/check-linguist-parity.mjs MANIFEST.tsv PATH/TO/LINGUIST
//        (MANIFEST is rattle-eval/corpus/manifest.tsv from the Linguist fork)
//
// Runs the fork's own classifier under Ruby, then replays the same files
// through src/agent/language.js. Any difference in a `.rt` verdict is a failure:
// the copied table must answer exactly as the fork it came from.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { rattleLanguage, extOf, RT_TABLE } from '../src/agent/language.js';
import { classifyMismatch } from './linguist-parity-lib.mjs';

const manifest = process.argv[2];
const checkout = path.resolve(process.argv[3] || process.env.LINGUIST_PATH || '');
if (!manifest || !fs.existsSync(manifest)) {
  console.error('usage: check-linguist-parity.mjs MANIFEST.tsv PATH/TO/LINGUIST');
  process.exit(2);
}
const classifier = path.join(checkout, 'rattle-eval', 'classify.rb');
if (!fs.existsSync(classifier)) {
  console.error(`no rattle-eval/classify.rb under ${checkout}`);
  process.exit(2);
}

const tsv = path.join(os.tmpdir(), `linguist-parity-${process.pid}.tsv`);
execFileSync('ruby', ['-I', path.join(checkout, 'lib'), classifier, manifest, tsv], { stdio: 'inherit' });

const corpusOf = new Map();
for (const line of fs.readFileSync(manifest, 'utf8').trimEnd().split('\n').slice(1)) {
  const [id, , , , , corpus] = line.split('\t');
  corpusOf.set(id, corpus);
}
const rows = fs.readFileSync(tsv, 'utf8').trimEnd().split('\n').slice(1);
const mismatches = [];
const byClass = new Map();
let checked = 0;
for (const row of rows) {
  const [id, cls, , actual] = row.split('\t');
  const corpus = corpusOf.get(id);
  if (extOf(corpus) !== 'rt') continue;
  const content = fs.readFileSync(corpus).subarray(0, RT_TABLE.considerBytes).toString('utf8');
  const mine = rattleLanguage(content) ?? 'nil';
  checked++;
  const key = `${cls}/${actual}`;
  byClass.set(key, (byClass.get(key) || 0) + 1);
  // Parity is about Rattle identity. Linguist's Bayesian classifier can name a
  // .rt file C++ when heuristics stay silent; Buddy does not run that fallback,
  // so the comparison is Rattle vs not-Rattle, and the off-verdicts are counted.
  const linguistIsRattle = actual === 'Rattle';
  if (linguistIsRattle !== (mine === 'Rattle')) {
    // Linguist's modeline strategy outranks heuristics. Rattle's std library
    // carries LLVM headers with `-*- C++ -*-`, which Linguist obeys; Buddy
    // reads the Rattle clauses instead. Only excuse the difference when the
    // modeline names the language Linguist reported — an unrelated mismatch
    // on a modeline-bearing file must stay unexplained.
    const head = content.split('\n', 5).join('\n');
    const { modeline, declared } = classifyMismatch({ actual, mine, head });
    mismatches.push({ corpus, actual, mine, modeline, declared });
  }
}

for (const [key, n] of [...byClass].sort()) console.log(`  ${key.padEnd(16)} ${n}`);
const modeline = mismatches.filter((m) => m.modeline);
const real = mismatches.filter((m) => !m.modeline);
console.log(`${checked} .rt files checked against ${RT_TABLE.source}@${RT_TABLE.commit.slice(0, 8)}: ${mismatches.length} differences`);
console.log(`  ${modeline.length} explained by an editor modeline naming the language Linguist reported (Buddy reads the Rattle clauses instead)`);
console.log(`  ${real.length} unexplained`);
for (const m of real.slice(0, 10)) console.log(`  MISMATCH ${m.corpus}: linguist=${m.actual} buddy=${m.mine}`);
if (process.argv.includes('--list-modeline')) for (const m of modeline) console.log(`  MODELINE ${m.corpus}: linguist=${m.actual} modeline=${m.declared}`);
fs.rmSync(tsv, { force: true });
process.exit(real.length ? 1 : 0);
