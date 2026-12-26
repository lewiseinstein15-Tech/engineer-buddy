// Offline microbenchmark: deterministic scripted responses, not a model-quality benchmark.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createChat } from '../src/agent/chat.js';
import { buildExperienceIndex, recallLessons, experienceFile } from '../src/lessons.js';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-intel-bench-'));
const harness = { systemprompt: '', memory: '', toolGuidance: '', guardrails: '' };
async function scenario(enabled, hard) {
  let calls = 0; const events = [];
  const responses = hard
    ? ['{"tool":"say","message":"4"}', '{"action":"replace","confidence":0.9,"issue":"incorrect sum","evidence":"2+3 equals 5"}', '{"tool":"say","message":"5"}', '{"action":"preserve"}']
    : ['{"tool":"say","message":"hello"}'];
  const router = { order: ['scripted'], async chat() { calls++; return { text: responses.shift(), gateway: 'scripted', model: 'scripted' }; } };
  const chat = createChat({ root: temp, router, tools: [], harness, refinement: { enabled }, onEvent: (e) => events.push(e) });
  const start = performance.now();
  const answer = await chat.turn(hard ? 'Calculate 2+3 and verify the result' : 'hello');
  const usage = chat.usage();
  return { task: hard ? 'scripted math correction' : 'simple greeting', mode: enabled ? 'review on' : 'baseline', correct: answer.said === (hard ? '5' : 'hello'), latencyMs: +(performance.now() - start).toFixed(3), calls, reviewPasses: events.filter((e) => e.type === 'refinement').length, estimatedTokensIn: usage.tokIn, estimatedTokensOut: usage.tokOut };
}
try {
  const scenarios = [];
  for (const hard of [false, true]) for (const enabled of [false, true]) scenarios.push(await scenario(enabled, hard));
  const source = Array.from({ length: 400 }, (_, i) => `## task ${i}\n- cue: topic${i} test\n- lesson: check topic${i} evidence\n`).join('\n');
  const file = experienceFile(temp); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, source);
  // Baseline replicates the pre-cache fresh-read/rebuild path for each lookup.
  const iterations = 100;
  const bench = (fn) => { const start = performance.now(); for (let i = 0; i < iterations; i++) fn(); return +(performance.now() - start).toFixed(3); };
  const baseline = bench(() => recallLessons(temp, 'topic123', { index: buildExperienceIndex(fs.readFileSync(file, 'utf8')) }));
  recallLessons(temp, 'topic123');
  const cached = bench(() => recallLessons(temp, 'topic123'));
  console.log(JSON.stringify({ disclaimer: 'Offline scripted model; no real provider, tokens estimated, timings are local microbenchmarks, not evidence of general model quality.', scenarios, memoryRetrieval: { iterations, entries: 400, baselineMs: baseline, cachedMs: cached, freshDiskReadEveryLookup: true }, processRssBytes: process.memoryUsage().rss }, null, 2));
} finally { fs.rmSync(temp, { recursive: true, force: true }); }
