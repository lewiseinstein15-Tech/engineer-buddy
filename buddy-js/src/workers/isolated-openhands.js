// Experimental Linux namespaces worker. Not suitable for multi-tenant use.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createStagedWorkspace } from './staged-workspace.js';
import { createModelEgress } from './model-egress.js';
import { runOpenHandsSdk } from './openhands-sdk.js';
import { probeOfflineVerification } from './isolated-verify.js';

const bridge = fileURLToPath(new URL('./openhands_sdk.py', import.meta.url));

export function inspectIsolatedWorker({ python = process.env.OPENHANDS_SDK_PYTHON || 'python3', env = process.env } = {}) {
  const sandbox = probeOfflineVerification(); if (!sandbox.ok) throw new Error(sandbox.reason);
  const socat = spawnSync('/usr/bin/socat', ['-V'], { stdio: 'ignore', timeout: 5000 }); if (socat.status !== 0) throw new Error('isolated worker requires /usr/bin/socat');
  const model = env.LLM_MODEL || '', key = env.LLM_API_KEY || '', baseUrl = env.LLM_BASE_URL || '';
  if (!model.startsWith('openai/') || model.length <= 7 || !key || !baseUrl) throw new Error('isolated worker requires LLM_MODEL=openai/<model>, LLM_API_KEY and an HTTPS LLM_BASE_URL');
  let url; try { url = new URL(baseUrl); } catch { throw new Error('invalid HTTPS LLM_BASE_URL'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('isolated worker requires a fixed HTTPS LLM_BASE_URL without credentials, query or fragment');
  const code = 'import json,sys,sysconfig,importlib.metadata; print(json.dumps({"python":sys.executable,"prefix":sys.prefix,"base":sys.base_prefix,"site":sysconfig.get_paths()["purelib"],"sdk":importlib.metadata.version("openhands-sdk")}))';
  const p = spawnSync(python, ['-I', '-c', code], { timeout: 15000, encoding: 'utf8', maxBuffer: 65536, env: { PATH: env.PATH || '/usr/bin:/bin', LANG: 'C.UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'] });
  if (p.status !== 0) throw new Error('SDK Python environment is unavailable or missing openhands-sdk');
  let info; try { info = JSON.parse(p.stdout.trim()); } catch { throw new Error('invalid SDK Python environment metadata'); }
  if (![info.python, info.prefix, info.base, info.site].every(x => typeof x === 'string' && path.isAbsolute(x) && !x.includes('\n') && fs.existsSync(x))) throw new Error('SDK Python environment paths are invalid');
  // Refuse mounting broad host roots or home; use a dedicated SDK venv.
  for (const [kind, dir] of [['environment', info.prefix], ['runtime', info.base]]) {
    const real = fs.realpathSync(dir);
    const forbidden = ['/', '/home', '/root', os.homedir()];
    if (kind === 'environment') forbidden.push('/usr', '/usr/local');
    if (forbidden.includes(real) || real === '/tmp' || real.startsWith('/tmp/')) throw new Error('isolated worker requires dedicated SDK paths outside /tmp and broad host roots');
  }
  if (!info.python.startsWith(info.prefix + '/') || !info.site.startsWith(info.prefix + '/')) throw new Error('SDK interpreter must belong to its dedicated environment');
  return { ...info, model: model.slice(7), baseUrl, key };
}

export async function runIsolatedOpenHands({ root, prompt, python, timeoutMs = 600000, signal, onEvent, approve, approvePromotion = approve, env = process.env }) {
  if (signal?.aborted) return { ok: false, reason: 'aborted' };
  if (typeof approve !== 'function' || typeof approvePromotion !== 'function') return { ok: false, reason: 'isolated worker requires interactive action and promotion approval' };
  let stage, proxy, socketDir;
  try {
    const info = inspectIsolatedWorker({ python, env });
    stage = createStagedWorkspace(root);
    socketDir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-proxy-')); fs.chmodSync(socketDir, 0o700);
    proxy = await createModelEgress({ socketPath: path.join(socketDir, 'model.sock'), baseUrl: info.baseUrl, apiKey: info.key, model: info.model });
    // Read-only SDK runtime; the proxy socket is the only bridge out of the
    // network namespace. No real key or host HOME enters the sandbox.
    const args = ['--as=2147483648:2147483648','--fsize=67108864:67108864','--nofile=256:256','--','bwrap',
      '--unshare-user','--unshare-all','--disable-userns','--cap-drop','ALL','--die-with-parent',
      '--ro-bind','/usr','/usr','--symlink','usr/bin','/bin','--symlink','usr/lib','/lib','--symlink','usr/lib64','/lib64',
      '--ro-bind',info.base,info.base,'--ro-bind',info.prefix,info.prefix,
      '--ro-bind',bridge,'/opt/buddy/bridge.py','--ro-bind',socketDir,'/run/buddy',
      '--proc','/proc','--dev','/dev','--size','67108864','--tmpfs','/tmp','--dir','/tmp/home',
      '--bind',stage.workspace,'/workspace','--chdir','/workspace','--clearenv',
      '--setenv','PATH',`${info.prefix}/bin:/usr/local/bin:/usr/bin:/bin`, '--setenv','HOME','/tmp/home','--setenv','TMPDIR','/tmp','--setenv','LANG','C.UTF-8',
      '--setenv','PYTHONUNBUFFERED','1','--setenv','OPENHANDS_SUPPRESS_BANNER','1',
      '--setenv','LLM_MODEL',`openai/${info.model}`,'--setenv','LLM_API_KEY','sandbox-proxy-token','--setenv','LLM_BASE_URL','http://127.0.0.1:18765/v1',
      '--','/bin/sh','-c','/usr/bin/socat TCP-LISTEN:18765,bind=127.0.0.1,reuseaddr,fork UNIX-CONNECT:/run/buddy/model.sock >/dev/null 2>&1 & exec "$1" "$2"','buddy-worker',info.python,'/opt/buddy/bridge.py'];
    const result = await runOpenHandsSdk({ root, prompt, timeoutMs, signal, onEvent, approve, env: {}, execution: { command: 'prlimit', args, cwd: '/', env: { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8' }, workspace: '/workspace' } });
    if (!result.ok || signal?.aborted) return { ...result, ok: false, reason: signal?.aborted ? 'aborted' : result.reason };
    const promotion = await stage.promote(async (preview) => {
      if (signal?.aborted) return false;
      return (await approvePromotion([{ tool: 'promote_staged_file', action: { warning: 'Approve this complete file change into the real checkout. No verification has run yet.', ...preview } }], signal)) === true && !signal?.aborted;
    });
    return promotion.ok ? { ...result, reason: `staged file promoted: ${promotion.path}; verification still required`, modelRequests: proxy.requestCount } : { ok: false, reason: promotion.reason, events: result.events };
  } catch (e) { return { ok: false, reason: `isolated worker failed: ${String(e.message || e).replaceAll(env.LLM_API_KEY || '\u0000', '[redacted]').slice(0, 400)}` }; }
  finally { if (proxy) try { await proxy.close(); } catch {} if (stage) try { stage.close(); } catch {} if (socketDir) try { fs.rmSync(socketDir, { recursive: true, force: true }); } catch {} }
}
