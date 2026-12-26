// toolsmith.js — scaffold a user tool without silently enabling it.
//
// Default output is `.buddy/toolsmith/<name>/` (staging). `--install` is the
// explicit second step that copies it to `.buddy/tools/<name>/`, where the
// loader will see it. User tools run in a child process and are approval-gated
// unless their manifest says `safe: true`; a scaffold must not pretend either.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const NAME_RE = /^[a-z][a-z0-9_-]{1,39}$/;

function filesFor(name, description) {
  const manifest = {
    name,
    description: description || `User tool ${name}`,
    version: 1,
    argsSchema: {
      type: 'object',
      properties: { input: { type: 'string', description: 'Input for the tool' } },
      required: ['input'],
    },
    safe: false,
    maxCalls: 4,
    timeoutMs: 30000,
  };
  const index = `// ${name} — zero-dependency user tool. Runs in a child process.\nexport async function run(args = {}, ctx = {}) {\n  const input = String(args.input ?? '').trim();\n  if (!input) return 'ERROR: input is required';\n  return \`${name}: \${input}\`;\n}\n`;
  const test = `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { run } from './index.js';\n\ntest('${name}: returns the input', async () => {\n  assert.equal(await run({ input: 'hello' }), '${name}: hello');\n});\n\ntest('${name}: refuses empty input', async () => {\n  assert.match(await run({}), /ERROR/);\n});\n`;
  return { manifest: `${JSON.stringify(manifest, null, 2)}\n`, index, test };
}

/**
 * @param {{root?: string, name: string, description?: string, install?: boolean, force?: boolean}} opts
 * @returns {{dir: string, installed: boolean, files: string[]}}
 */
export function scaffoldUserTool({ root = process.cwd(), name, description = '', install = false, force = false } = {}) {
  const toolName = String(name || '').trim();
  if (!NAME_RE.test(toolName)) throw new Error(`tool name must match ${NAME_RE} (got ${JSON.stringify(name)})`);
  const rootAbs = path.resolve(root);
  const stage = path.join(rootAbs, '.buddy', 'toolsmith', toolName);
  const target = path.join(rootAbs, '.buddy', 'tools', toolName);
  if ((install ? target : stage) && fs.existsSync(install ? target : stage) && !force) {
    throw new Error(`${install ? target : stage} already exists — pass --force to overwrite`);
  }
  const files = filesFor(toolName, description);
  fs.mkdirSync(stage, { recursive: true });
  fs.writeFileSync(path.join(stage, 'manifest.json'), files.manifest, 'utf8');
  fs.writeFileSync(path.join(stage, 'index.js'), files.index, 'utf8');
  fs.writeFileSync(path.join(stage, 'test.js'), files.test, 'utf8');
  if (!install) return { dir: stage, installed: false, files: ['manifest.json', 'index.js', 'test.js'] };
  // Install is the eval gate: the generated test must pass before the loader
  // can see the tool. A failing scaffold stays staged, never half-enabled.
  const check = spawnSync(process.execPath, ['--test', 'test.js'], { cwd: stage, encoding: 'utf8', timeout: 30000 });
  if (check.status !== 0) throw new Error(`eval failed — tool left staged at ${stage}: ${(check.stderr || check.stdout || '').trim().slice(-400)}`);
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });
  fs.cpSync(stage, target, { recursive: true });
  return { dir: target, installed: true, files: ['manifest.json', 'index.js', 'test.js'] };
}
