import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const bridge = fileURLToPath(new URL('./openhands_sdk.py', import.meta.url));
// Explicit approvals only; no handler, timeout, malformed protocol or abort = deny.
export function runOpenHandsSdk({ root, prompt, python = process.env.OPENHANDS_SDK_PYTHON || 'python3', timeoutMs = 600000, signal, onEvent = () => {}, approve = null, mcpConfig = {}, env = process.env, execution = null }) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve({ ok: false, reason: 'aborted' });
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-sdk-'));
    const workerEnv = { PATH: env.PATH || '', HOME: home, LANG: 'C.UTF-8', PYTHONUNBUFFERED: '1', OPENHANDS_SUPPRESS_BANNER: '1' };
    for (const name of ['LLM_MODEL', 'LLM_API_KEY', 'LLM_BASE_URL']) if (typeof env[name] === 'string') workerEnv[name] = env[name];
    const approvalController = new AbortController();
    let child, timer, buffer = '', result = null, busyApproval = false, stopped = false, finished = false, count = 0;
    const kill = () => { try { if (process.platform !== 'win32' && child?.pid) process.kill(-child.pid, 'SIGKILL'); else child?.kill('SIGKILL'); } catch {} };
    const stop = () => { stopped = true; approvalController.abort(); kill(); };
    const done = (out) => {
      if (finished) return; finished = true; approvalController.abort(); clearTimeout(timer); signal?.removeEventListener('abort', stop);
      try { fs.rmSync(home, { recursive: true, force: true }); } catch {}
      resolve({ ...out, events: count });
    };
    try { child = spawn(execution?.command || python, execution?.args || [bridge], { cwd: execution?.cwd || root, env: execution?.env || workerEnv, shell: false, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch (e) { return done({ ok: false, reason: `SDK worker could not start: ${e.code || 'unknown'}` }); }
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
    timer = setTimeout(stop, Math.max(1000, Math.min(3600000, Number(timeoutMs) || 600000)));
    child.stdin.on('error', () => {}); child.stderr.resume();
    child.stdin.write(`${JSON.stringify({ root: execution?.workspace || root, prompt: String(prompt), mcpConfig })}\n`);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      if (buffer.length > 256000 && !buffer.includes('\n')) { stop(); return; }
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx); buffer = buffer.slice(idx + 1);
        if (line.length > 200000) { stop(); return; }
        let event; try { event = JSON.parse(line); } catch { stop(); return; }
        if (event?.type === 'event') {
          count++; const kind = String(event.kind || '').replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 60);
          const tool = typeof event.tool === 'string' && /^[A-Za-z0-9_.-]{1,60}$/.test(event.tool) ? event.tool : null;
          if (count <= 200) try { onEvent({ type: 'workerEvent', kind, ...(tool ? { tool } : {}) }); } catch {}
        } else if (event?.type === 'approval') {
          if (busyApproval || !Array.isArray(event.actions) || !event.actions.length || event.actions.length > 10) { stop(); return; }
          busyApproval = true;
          Promise.resolve().then(() => typeof approve === 'function' ? approve(event.actions, approvalController.signal) : false).catch(() => false).then((allowed) => {
            busyApproval = false;
            if (!finished && !stopped) child.stdin.write(`${JSON.stringify({ allow: allowed === true })}\n`);
          });
        } else if (event?.type === 'result' && typeof event.ok === 'boolean') result = { ok: event.ok, reason: String(event.reason || '').slice(0, 500) };
        else { stop(); return; }
      }
    });
    child.on('error', (e) => done({ ok: false, reason: `SDK worker error: ${e.code || 'unknown'}` }));
    child.on('close', (code) => done(stopped ? { ok: false, reason: signal?.aborted ? 'aborted' : 'worker stopped or timed out' } : result?.ok && code === 0 ? result : { ok: false, reason: result?.reason || `SDK worker exited ${code ?? 'without status'}` }));
  });
}
