// Cross-directory workspace tools: mount another checkout without relaunching
// Buddy, keep review mounts read-only, and run a command inside an alias.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalScope, buildLocalTools, buildHarnessInspectTool } from '../src/tools/local.js';
import { buildExtraRoots, addProjectDir, listConfiguredDirs } from '../src/tools/roots.js';
import { buildEnvironmentContext } from '../src/agent/environment.js';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-workspace-'));
}

function toolsFor(root) {
  const scope = new LocalScope(root);
  return { scope, tools: Object.fromEntries(buildLocalTools({ scope }).map((t) => [t.name, t])) };
}

test('workspace_add: mounts another directory read-only and persists the mode', async () => {
  const main = tmp();
  const other = tmp();
  fs.writeFileSync(path.join(other, 'README.md'), '# other\n');
  const { scope, tools } = toolsFor(main);

  const added = await tools.workspace_add.run({ path: other, alias: 'other', mode: 'ro' });
  assert.match(added, /mounted "other\/"/);
  assert.equal(scope.rootMode('other'), 'ro');
  assert.match(scope.read('other/README.md').content, /# other/);
  assert.throws(() => scope.write('other/new.txt', 'nope'), /read-only/);

  assert.deepEqual(listConfiguredDirs(main).project, [path.resolve(other)]);
  assert.equal(listConfiguredDirs(main).projectModes[path.resolve(other)], 'ro');
  const roots = buildExtraRoots(main);
  assert.equal(roots[0].mode, 'ro');

  const listed = await tools.workspace_list.run({});
  assert.match(listed, /other\/ .*\(ro\)/);

  const removed = await tools.workspace_remove.run({ alias: 'other' });
  assert.match(removed, /unmounted/);
  assert.equal(scope.extra.has('other'), false);
});

test('workspace_add: rw mount allows writes and bash cwd addresses the alias', async () => {
  const main = tmp();
  const other = tmp();
  fs.writeFileSync(path.join(other, 'package.json'), '{"name":"other"}\n');
  const { scope, tools } = toolsFor(main);
  await tools.workspace_add.run({ path: other, alias: 'other', mode: 'rw' });
  scope.write('other/generated.txt', 'ok');
  assert.equal(fs.readFileSync(path.join(other, 'generated.txt'), 'utf8'), 'ok');

  const r = await tools.bash.run({ command: 'pwd', cwd: 'other' });
  // The shell reports its own spelling of the mount (a POSIX path under the
  // Windows build), so compare the distinctive directory name.
  assert.ok(r.replace(/\\/g, '/').includes(path.basename(other)), `bash cwd should be the mount (got ${r})`);
  const bad = await tools.bash.run({ command: 'pwd', cwd: '../outside' });
  assert.match(bad, /unsafe path/);
});

test('environment context: real date, timezone, roots and sandbox state', () => {
  const root = tmp();
  const other = tmp();
  const env = buildEnvironmentContext({
    root,
    extraRoots: [{ alias: 'other', path: other, mode: 'ro' }],
    now: new Date('2026-12-17T10:30:00Z'),
    timeZone: 'UTC',
    version: '9.9.9',
    toolCount: 42,
    sandbox: { enabled: true, backend: 'bwrap', capability: { ok: true }, fsRestricted: true },
  });
  assert.match(env, /Current date: 2026-12-17/);
  assert.match(env, /Timezone: UTC/);
  assert.match(env, new RegExp(`Working directory: ${root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(env, /other\/ → .*\(ro\)/);
  assert.match(env, /Sandbox: workspace-write · bwrap · network off · writes confined/);
  assert.match(env, /Buddy version: 9\.9\.9/);
  assert.match(env, /Registered tools: 42/);
  assert.match(env, /workspace_add/);
});

test('harness_inspect: reports the real tool surface, mounts and lessons', async () => {
  const root = tmp();
  const other = tmp();
  const scope = new LocalScope(root);
  scope.addRoot('other', other);
  const inspect = buildHarnessInspectTool({
    scope,
    tools: [{ name: 'fs_read', description: 'read a file' }, { name: 'bash', description: 'run', risky: true }],
    skills: [{ name: 'review' }],
    sandbox: { enabled: true, backend: 'bwrap' },
    lsp: { on: true },
  });
  const out = await inspect.run({});
  assert.match(out, /Tools \(3\)/);
  assert.match(out, /fs_read/);
  assert.match(out, /bash \[risky\]/);
  assert.match(out, /Skills \(1\): review/);
  assert.match(out, /other\/ → .*\(rw\)/);
  assert.match(out, /Sandbox: workspace-write \(bwrap\)/);
});

test('harness_propose: validates, backs up and writes a durable harness edit', async () => {
  const root = tmp();
  const { tools } = toolsFor(root);
  const out = await tools.harness_propose.run({ path: 'tool_guidance.md', content: 'Prefer the smallest tool that proves the point.\n' });
  assert.match(out, /harness updated: .buddy\/harness\/tool_guidance\.md/);
  assert.equal(fs.readFileSync(path.join(root, '.buddy', 'harness', 'tool_guidance.md'), 'utf8'), 'Prefer the smallest tool that proves the point.\n');
  const bad = await tools.harness_propose.run({ path: '../escape.md', content: 'x' });
  assert.match(bad, /proposal rejected/);
});

test('cross-root: test and git tools accept an alias root', async () => {
  const main = tmp();
  const other = tmp();
  fs.mkdirSync(path.join(other, 'test'), { recursive: true });
  fs.writeFileSync(path.join(other, 'test', 'sample.test.js'), "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('sample', () => assert.equal(1, 1));\n");
  const { tools } = toolsFor(main);
  await tools.workspace_add.run({ path: other, alias: 'other', mode: 'ro' });

  const tested = await tools.test.run({ root: 'other' });
  assert.match(tested, /tests: 1 run · 1 passed/);

  const { spawnSync } = await import('node:child_process');
  spawnSync('git', ['init', '-q'], { cwd: other });
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'add', '-A'], { cwd: other });
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'init'], { cwd: other });
  const status = await tools.git.run({ op: 'status', root: 'other' });
  assert.match(status, /master|main|working tree clean/);
  const conflicts = await tools.git_write.run({ op: 'conflicts', root: 'other' });
  assert.doesNotMatch(conflicts, /^ERROR/);
  const bad = await tools.git_write.run({ op: 'conflicts', root: 'missing-root' });
  assert.match(bad, /^ERROR: /);
});
