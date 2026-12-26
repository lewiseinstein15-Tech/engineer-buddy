import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeTools, systemPromptFor } from '../src/agent/agent.js';
import { buildSystemPrompt } from '../src/agent/chat.js';

const tool = (name, description, args = '{}') => ({ name, description, args });

test('describeTools: no budget keeps every description verbatim', () => {
  const tools = [tool('fs_read', 'Read a file from the workspace.'), tool('web_search', 'Search the web for current results.')];
  const out = describeTools(tools);
  assert.match(out, /Read a file from the workspace\./);
  assert.match(out, /Search the web for current results\./);
});

test('describeTools: a tight budget compacts prose but keeps every tool name and args', () => {
  const tools = [
    tool('fs_read', 'Read a file from the workspace. It returns the full text with a line count and refuses secrets.'),
    tool('web_search', 'Search the web for current results. Returns ranked title, URL and snippet for each hit.'),
  ];
  const out = describeTools(tools, { maxChars: 120 });
  assert.ok(out.length > 0);
  assert.match(out, /- fs_read:/);
  assert.match(out, /- web_search:/);
  assert.match(out, /args: \{\}/);
  assert.ok(out.length < describeTools(tools).length);
});

test('buildSystemPrompt: the default tool budget keeps the menu under the small-gateway ceiling', () => {
  const tools = Array.from({ length: 41 }, (_, i) => tool(`tool_${i}`, `Description for tool ${i}. `.repeat(12), '{"path":"x"}'));
  const prompt = buildSystemPrompt({ harness: { systemprompt: '', memory: '', toolGuidance: '', guardrails: '' }, tools });
  assert.ok(prompt.length < 16000, `prompt is ${prompt.length} chars`);
  assert.match(prompt, /- tool_0:/);
  assert.match(prompt, /- tool_40:/);
});

test('systemPromptFor: the bounded agent prompt still carries the full menu', () => {
  const out = systemPromptFor([tool('fs_read', 'Read a file.')]);
  assert.match(out, /Available tools:/);
  assert.match(out, /fs_read/);
});
