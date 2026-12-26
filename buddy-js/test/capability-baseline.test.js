import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseNodeTestSummary } from '../scripts/capability-baseline.mjs';

test('baseline parser records final aggregate and explicit skips', () => {
 const text = 'ok 1 - required case\nok 2 - network feature # SKIP requires optional runtime\n# tests 9\n# pass 8\n# fail 0\n# tests 12\n# suites 2\n# pass 10\n# fail 1\n# cancelled 0\n# skipped 1\n# todo 0\n';
 const result = parseNodeTestSummary(text);
 assert.deepEqual(result, { tests: 12, suites: 2, pass: 10, fail: 1, cancelled: 0, skipped: 1, todo: 0, skippedTests: [{ name: 'network feature', reason: 'requires optional runtime' }] });
});
test('baseline parser does not mistake missing summary for success', () => {
 const result = parseNodeTestSummary('npm could not start');
 assert.equal(result.tests, null); assert.equal(result.fail, null); assert.deepEqual(result.skippedTests, []);
});
test('baseline parser records skips without a stated reason', () => {
 assert.deepEqual(parseNodeTestSummary('ok 314 - offline check # SKIP\n').skippedTests, [{ name: 'offline check', reason: 'not specified' }]);
});
