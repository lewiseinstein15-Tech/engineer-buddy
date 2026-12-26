// Optional legacy OpenHands CLI adapter. Headless mode auto-approves actions;
// this adapter provides observation and a timeout, NOT an execution sandbox.
import { spawn } from 'node:child_process';

export function runOpenHands({ root, prompt, command = 'openhands', timeoutMs = 600000, signal, onEvent = () => {} }) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve({ ok: false, reason: 'aborted', events: 0 });
    const timeout = Math.max(1000, Math.min(3600000, Number(timeoutMs) || 600000));
    let child, count = 0, buffer = '', timedOut = false, aborted = false, settled = false;
    const finish = (result) => {
      if (settled) return; settled = true; clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve({ ...result, events: count });
    };
    try {
      child = spawn(command, ['--headless', '--json', '-t', String(prompt)], {
        cwd: root, shell: false, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32',
        // OpenHands needs its own provider configuration. Inherited environment
        // is NOT a secret boundary; warn operators and use a disposable VM.
      });
    } catch (error) { return resolve({ ok: false, reason: String(error.message).slice(0, 200), events: 0 }); }
    const kill = () => { try { if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch {} };
    const onAbort = () => { aborted = true; kill(); };
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeout);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      if (buffer.length > 65536 && !buffer.includes('\n')) buffer = '';
      let n;
      while ((n = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, n); buffer = buffer.slice(n + 1);
        if (line.length > 65536) continue;
        try {
          const obj = JSON.parse(line); if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
          count++;
          // Only bounded category metadata is surfaced, never raw tool output or secrets.
          const kind = String(obj.kind || obj.type || 'event').replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 60) || 'event';
          // Tool name only: do not stream arguments, output, messages or secrets.
          const tool = typeof obj.tool_name === 'string' && /^[A-Za-z0-9_.-]{1,60}$/.test(obj.tool_name) ? obj.tool_name : null;
          if (count <= 200) { try { onEvent({ type: 'workerEvent', kind, ...(tool ? { tool } : {}) }); } catch {} }
        } catch {}
      }
    });
    child.stderr.resume(); // Do not record potentially sensitive diagnostics.
    child.on('error', (e) => finish({ ok: false, reason: e.code === 'ENOENT' ? 'OpenHands CLI not found' : `worker error: ${e.code || 'unknown'}` }));
    child.on('close', (code) => finish({ ok: code === 0 && !timedOut && !aborted, exitCode: code, reason: timedOut ? 'worker timed out' : aborted ? 'worker aborted' : code === 0 ? 'worker exited successfully (not verification)' : `worker exited ${code ?? 'without status'}` }));
  });
}
