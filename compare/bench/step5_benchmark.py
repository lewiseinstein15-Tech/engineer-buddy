#!/usr/bin/env python3
"""step5_benchmark.py - original vs Rattle, same model and prompts.

Both implementations talk to one local HTTPS bridge. The bridge forwards to
Kilo for the real phase, or to a local scripted model for the fake phase, so
both sides take the same path and token accounting is shared.

    python3 compare/bench/step5_benchmark.py --repeats 10 --fake-repeats 10

The real phase uses four synthetic coding tasks. The fake phase uses the
fix-bug task with a scripted model. No private code or secrets are sent: every
workspace is generated below /tmp from the seeds in this file.
"""
import argparse
import json
import math
import os
import re
import shutil
import socket
import ssl
import statistics
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BUDDY = ROOT / "build/native/buddy"
BUDDY_NET = ROOT / "buddy-next/rust/buddy-net/target/release/buddy-net"
NODE = shutil.which("node") or "node"
MODEL = os.environ.get("BUDDY_STEP5_MODEL", "upstage/solar-mini-4-5-free")
COMMON_TOOLS = "fs_read,fs_write,fs_append,fs_replace,fs_edit,multi_edit,fs_list,fs_search,glob,bash,test,todo,skill"
KILO = "https://api.kilo.ai/api/openrouter/v1/chat/completions"
UPSTREAM = os.environ.get("BUDDY_STEP5_UPSTREAM", KILO)
AUTH = os.environ.get("BUDDY_STEP5_AUTH", "Bearer anonymous")
TIMEOUT_REAL = 120.0
TIMEOUT_FAKE = 20.0

TASKS = [
    {
        "name": "fix-bug",
        "prompt": "app.js has a bug: add(2, 3) returns -1. Read the file and fix it so add returns the sum. Then say what you changed.",
        "seed": {"app.js": "export function add(a, b) {\n  return a - b;\n}\n"},
        "verify": lambda d: re.search(r"return\s+a\s*\+\s*b\s*;", (d / "app.js").read_text())
        and not re.search(r"return\s+a\s*-\s*b\s*;", (d / "app.js").read_text()),
    },
    {
        "name": "add-function",
        "prompt": "math.js exports add only. Add and export a subtract(a, b) function in the same file, following the same style. Do not break add.",
        "seed": {"math.js": "export function add(a, b) {\n  return a + b;\n}\n"},
        "verify": lambda d: re.search(r"export function subtract\s*\(", (d / "math.js").read_text())
        and re.search(r"export function add\s*\(", (d / "math.js").read_text()),
    },
    {
        "name": "write-test",
        "prompt": "calc.js exports add and mul. Create calc.test.js using the node:test module and node:assert that tests both functions. Run it with `node --test` and make sure it passes.",
        "seed": {
            "calc.js": "export function add(a, b) {\n  return a + b;\n}\n\nexport function mul(a, b) {\n  return a * b;\n}\n",
            "package.json": '{ "name": "calc", "type": "module", "version": "1.0.0" }\n',
        },
        "verify": lambda d: (d / "calc.test.js").exists()
        and "node:test" in (d / "calc.test.js").read_text()
        and "add" in (d / "calc.test.js").read_text()
        and "mul" in (d / "calc.test.js").read_text(),
    },
    {
        "name": "rename-symbol",
        "prompt": "The function calc in total.js is badly named. Rename it to computeTotal everywhere it is used in this workspace, including the test file, and keep the tests passing.",
        "seed": {
            "total.js": "export function calc(items) {\n  return items.reduce((sum, n) => sum + n, 0);\n}\n",
            "total.test.js": "import test from 'node:test';\nimport assert from 'node:assert';\nimport { calc } from './total.js';\n\ntest('sums', () => {\n  assert.equal(calc([1, 2, 3]), 6);\n});\n",
            "package.json": '{ "name": "total", "type": "module", "version": "1.0.0" }\n',
        },
        "verify": lambda d: re.search(r"export function computeTotal\s*\(", (d / "total.js").read_text())
        and not re.search(r"\bcalc\b", (d / "total.js").read_text() + (d / "total.test.js").read_text()),
    },
]


def now_ms():
    return time.monotonic() * 1000.0


def estimate_tokens(text):
    return max(1, math.ceil(len(str(text)) / 4))


def p95(values):
    if not values:
        return None
    ordered = sorted(values)
    return ordered[max(0, math.ceil(0.95 * len(ordered)) - 1)]


def run(command, cwd=None, env=None, timeout=30):
    subprocess.run(command, cwd=cwd, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=timeout, check=False)


def make_certs(directory):
    ca_key = directory / "ca.key"
    ca_crt = directory / "ca.crt"
    server_key = directory / "server.key"
    server_csr = directory / "server.csr"
    server_crt = directory / "server.crt"
    ext = directory / "server.ext"
    ext.write_text(
        "subjectAltName=IP:127.0.0.1,DNS:localhost\n"
        "basicConstraints=critical,CA:FALSE\n"
        "keyUsage=critical,digitalSignature,keyEncipherment\n"
        "extendedKeyUsage=serverAuth\n"
    )
    run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-sha256", "-nodes",
         "-keyout", str(ca_key), "-out", str(ca_crt), "-days", "2",
         "-subj", "/CN=Buddy Step5 CA",
         "-addext", "basicConstraints=critical,CA:TRUE",
         "-addext", "keyUsage=critical,keyCertSign,cRLSign"])
    run(["openssl", "req", "-newkey", "rsa:2048", "-sha256", "-nodes",
         "-keyout", str(server_key), "-out", str(server_csr), "-subj", "/CN=127.0.0.1"])
    run(["openssl", "x509", "-req", "-in", str(server_csr), "-CA", str(ca_crt),
         "-CAkey", str(ca_key), "-CAcreateserial", "-out", str(server_crt),
         "-sha256", "-extfile", str(ext)])
    return ca_crt, server_crt, server_key


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class FakeModel:
    def __init__(self, delay_ms=2):
        model = self
        self.delay_ms = delay_ms
        self.calls = []
        self.lock = threading.Lock()

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *_args):
                pass

            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length)
                try:
                    payload = json.loads(raw or b"{}")
                except json.JSONDecodeError:
                    payload = {}
                messages = payload.get("messages") or []
                decision = scripted_policy(messages)
                content = decision if isinstance(decision, str) else json.dumps(decision)
                prompt_text = "\n".join(
                    str(m.get("content", "")) for m in messages if isinstance(m, dict)
                )
                with model.lock:
                    model.calls.append({"prompt_bytes": len(raw), "prompt_tokens": estimate_tokens(prompt_text)})
                if model.delay_ms:
                    time.sleep(model.delay_ms / 1000.0)
                body = json.dumps({
                    "id": "chatcmpl-fake",
                    "object": "chat.completion",
                    "model": "fake-model",
                    "choices": [{"index": 0, "message": {"role": "assistant", "content": content}, "finish_reason": "stop"}],
                    "usage": {"prompt_tokens": estimate_tokens(prompt_text), "completion_tokens": estimate_tokens(content), "total_tokens": estimate_tokens(prompt_text) + estimate_tokens(content)},
                }).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    @property
    def url(self):
        return f"http://127.0.0.1:{self.port}/v1/chat/completions"

    def close(self):
        self.server.shutdown()


def scripted_policy(messages):
    def flatten(content):
        return content if isinstance(content, str) else json.dumps(content)

    assistant = "\n".join(flatten(m.get("content", "")) for m in messages if m.get("role") == "assistant")
    observed = "\n".join(flatten(m.get("content", "")) for m in messages if m.get("role") == "user")
    already_edited = re.search(r'"tool"\s*:\s*"fs_(edit|replace)"', assistant)
    if re.search(r"OK replaced|replaced snippet", observed):
        return {"tool": "finish", "result": {"message": "fixed add()"}}
    if already_edited:
        return {"tool": "finish", "result": {"message": "edit already attempted"}}
    if "export function add" in observed:
        return {"tool": "fs_edit", "args": {"path": "app.js", "find": "return a - b;", "replace": "return a + b;"}}
    return {"tool": "fs_read", "args": {"path": "app.js"}}


class Bridge:
    """One HTTPS endpoint, one upstream, one token/rate ledger."""

    def __init__(self, cert, key, upstream, min_spacing_ms=0):
        self.upstream = upstream
        self.min_spacing_ms = min_spacing_ms
        self.calls = []
        self.lock = threading.Lock()
        self.last_start = 0.0
        bridge = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *_args):
                pass

            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length)
                status, body, headers = bridge.forward(raw)
                self.send_response(status)
                self.send_header("Content-Type", headers.get("Content-Type", "application/json"))
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(certfile=str(cert), keyfile=str(key))
        self.server.socket = context.wrap_socket(self.server.socket, server_side=True)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    @property
    def base(self):
        return f"https://127.0.0.1:{self.port}/v1"

    def forward(self, raw):
        with self.lock:
            for attempt in range(6):
                wait = max(0.0, self.min_spacing_ms / 1000.0 - (time.monotonic() - self.last_start))
                if wait:
                    time.sleep(wait)
                self.last_start = time.monotonic()
                started = time.monotonic()
                headers_out = {"Content-Type": "application/json"}
                if AUTH:
                    headers_out["Authorization"] = AUTH
                request = urllib.request.Request(
                    self.upstream,
                    data=raw,
                    headers=headers_out,
                    method="POST",
                )
                status = 0
                headers = {}
                body = b""
                try:
                    with urllib.request.urlopen(request, timeout=120) as response:
                        status = response.status
                        headers = dict(response.headers)
                        body = response.read()
                except urllib.error.HTTPError as error:
                    status = error.code
                    headers = dict(error.headers)
                    body = error.read()
                except Exception as error:  # noqa: BLE001 - transport kinds vary
                    body = json.dumps({"error": {"message": f"bridge: {error}"}}).encode()
                elapsed_ms = (time.monotonic() - started) * 1000.0
                if status in (429, 500, 502, 503, 504) and attempt < 5:
                    retry_after = headers.get("Retry-After") or headers.get("retry-after")
                    try:
                        delay = float(retry_after)
                    except (TypeError, ValueError):
                        delay = min(30.0, 2.0 ** attempt)
                    time.sleep(max(delay, 1.0))
                    continue
                prompt_tokens = 0
                completion_tokens = 0
                try:
                    parsed = json.loads(body)
                    usage = parsed.get("usage") or {}
                    prompt_tokens = int(usage.get("prompt_tokens") or 0)
                    completion_tokens = int(usage.get("completion_tokens") or 0)
                except (ValueError, TypeError):
                    pass
                self.calls.append({
                    "status": status,
                    "prompt_bytes": len(raw),
                    "prompt_tokens": prompt_tokens,
                    "completion_tokens": completion_tokens,
                    "elapsed_ms": round(elapsed_ms, 3),
                    "attempts": attempt + 1,
                    "error": body[:200].decode("utf-8", "replace") if status >= 300 else None,
                })
                if status == 0:
                    status = 502
                return status, body, headers
            return 502, json.dumps({"error": {"message": "bridge retries exhausted"}}).encode(), {}

    def close(self):
        self.server.shutdown()


def descendants(pid):
    found = []
    queue = [pid]
    while queue:
        current = queue.pop()
        try:
            text = Path(f"/proc/{current}/task/{current}/children").read_text().strip()
        except OSError:
            continue
        for child in text.split():
            if child.isdigit():
                found.append(int(child))
                queue.append(int(child))
    return found


def rss_kb(pid):
    try:
        for line in Path(f"/proc/{pid}/status").read_text().splitlines():
            if line.startswith("VmRSS:"):
                return int(line.split()[1])
    except (OSError, ValueError):
        pass
    return 0


def tree_rss(pid):
    total = rss_kb(pid)
    for child in descendants(pid):
        total += rss_kb(child)
    return total


def start_buddy_net(ca, bridge_port, proxy_port, log_path):
    command = [str(BUDDY_NET), "--listen", f"127.0.0.1:{proxy_port}",
               "--ca-file", str(ca), "--allow", "127.0.0.1",
               "--allow-port", str(bridge_port)]
    log = log_path.open("w")
    process = subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT,
                               start_new_session=True, text=True)
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f"buddy-net exited: {log_path.read_text()[-300:]}")
        try:
            if "listening" in log_path.read_text():
                return process
        except OSError:
            pass
        time.sleep(0.005)
    raise RuntimeError("buddy-net did not start")


def stop_process(process):
    if process is None:
        return
    try:
        os.killpg(os.getpgid(process.pid), 9)
    except (ProcessLookupError, PermissionError):
        pass
    try:
        process.wait(timeout=2)
    except subprocess.TimeoutExpired:
        pass


def config_for(side, task, bridge_base, model, proxy_url, max_steps=12, max_tokens=2048):
    permissions = {
        "defaultMode": "allow",
        "allow": ["fs_read(**)", "fs_write(**)", "fs_replace(**)", "fs_edit(**)",
                  "fs_append(**)", "fs_list(**)", "fs_search(**)", "glob(**)",
                  "Bash(node --test)", "Bash(npm test)", "test(**)"],
        "deny": [],
    }
    if side == "rattle":
        document = {
            "gatewayOrder": ["blockrun"],
            "gateways": {"blockrun": {"enabled": True, "baseUrl": bridge_base, "models": [model], "ctxLimit": 128000}},
            "agent": {"maxSteps": max_steps, "maxTokens": max_tokens},
            "timeouts": {"chatMs": 120000, "connectMs": 10000},
            "permissions": permissions,
            "net": {"proxyUrl": proxy_url} if proxy_url else {},
        }
    else:
        document = {
            "gatewayOrder": ["blockrun"],
            "gateways": {"ollama": {"enabled": False}},
            "providers": {"blockrun": {"enabled": True, "baseUrl": bridge_base, "models": [model]}},
            "agent": {"maxSteps": max_steps, "maxTokens": max_tokens},
            "timeouts": {"chatMs": 120000, "connectMs": 10000},
            "permissions": permissions,
        }
    return json.dumps(document, indent=2)


def seed_workspace(task):
    directory = Path(tempfile.mkdtemp(prefix=f"buddy-step5-{task['name']}-"))
    for name, content in task["seed"].items():
        (directory / name).write_text(content)
    return directory


def run_one(side, task, bridge, certs, model, repeats, log_dir, timeout):
    ca, server_crt, server_key = certs
    directory = seed_workspace(task)
    proxy_port = None
    helper = None
    proxy_url = None
    if side == "rattle":
        proxy_port = free_port()
        proxy_url = f"http://127.0.0.1:{proxy_port}"
    (directory / "buddy.config.json").write_text(
        config_for(side, task, bridge.base, model, proxy_url)
    )
    env = {
        **os.environ,
        "BUDDY_CONFIG": str(directory / "buddy.config.json"),
        "BUDDY_MODEL": model,
        "BUDDY_DISABLE_GATEWAYS": "kilo,llm7,pollinations,duckai,ollama",
        "BUDDY_DISABLE_PROVIDERS": "kilo,llm7,pollinations,duckai,ollama",
        "NODE_EXTRA_CA_CERTS": str(ca),
        "NODE_NO_WARNINGS": "1",
        "BUDDY_TOOL_ALLOW": COMMON_TOOLS,
    }
    if side == "rattle":
        helper = start_buddy_net(ca, bridge.port, proxy_port, log_dir / f"buddy-net-{task['name']}-{repeats}.log")
        command = [str(BUDDY), "-p", task["prompt"]]
    else:
        command = [NODE, str(ROOT / "buddy-js/src/index.js"), "-p", task["prompt"], "--yolo"]

    before = len(bridge.calls)
    started = time.perf_counter()
    process = subprocess.Popen(
        command, cwd=directory, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True, start_new_session=True,
    )
    peak = 0
    buddy_peak = 0
    helper_peak = 0
    timed_out = False
    while True:
        buddy_now = tree_rss(process.pid)
        helper_now = tree_rss(helper.pid) if helper else 0
        total_now = buddy_now + helper_now
        peak = max(peak, total_now)
        buddy_peak = max(buddy_peak, buddy_now)
        helper_peak = max(helper_peak, helper_now)
        if process.poll() is not None:
            break
        if time.perf_counter() - started > timeout:
            timed_out = True
            stop_process(process)
            break
        time.sleep(0.001)
    elapsed_ms = (time.perf_counter() - started) * 1000.0
    stdout, stderr = process.communicate()
    stop_process(helper)
    calls = bridge.calls[before:]
    verified = False
    verify_error = ""
    try:
        verified = bool(task["verify"](directory))
    except Exception as error:  # noqa: BLE001 - a missing output is a failed check
        verify_error = str(error)
    record = {
        "side": side,
        "task": task["name"],
        "run": repeats,
        "exit_code": process.returncode,
        "signal": process.returncode if process.returncode is not None and process.returncode < 0 else None,
        "timed_out": timed_out,
        "verified": verified,
        "verify_error": verify_error,
        "wall_ms": round(elapsed_ms, 3),
        "model_calls": len(calls),
        "http_attempts": sum(call["attempts"] for call in calls),
        "prompt_tokens": sum(call["prompt_tokens"] for call in calls),
        "completion_tokens": sum(call["completion_tokens"] for call in calls),
        "errors": sum(1 for call in calls if call["status"] != 200),
        "call_statuses": [call["status"] for call in calls],
        "call_errors": [call.get("error") for call in calls if call.get("error")],
        "peak_rss_kb": peak,
        "buddy_peak_rss_kb": buddy_peak,
        "helper_peak_rss_kb": helper_peak,
        "output_tail": (stdout + "\n" + stderr).strip().splitlines()[-8:],
    }
    shutil.rmtree(directory, ignore_errors=True)
    return record


def measure_startup(side, certs, runs=10):
    env = {**os.environ, "NODE_NO_WARNINGS": "1"}
    if side == "rattle":
        command = [str(BUDDY), "--version"]
    else:
        command = [NODE, str(ROOT / "buddy-js/src/index.js"), "--version"]
    times = []
    failures = 0
    for _ in range(runs):
        started = time.perf_counter()
        result = subprocess.run(command, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        times.append((time.perf_counter() - started) * 1000.0)
        if result.returncode != 0:
            failures += 1
    return {
        "median_ms": round(statistics.median(times), 3),
        "p95_ms": round(p95(times), 3),
        "failures": failures,
        "runs": runs,
    }


def summarize(records):
    by_side = {}
    for side in ("original", "rattle"):
        subset = [r for r in records if r["side"] == side]
        wall = [r["wall_ms"] for r in subset]
        peak = [r["peak_rss_kb"] for r in subset]
        tokens = [r["prompt_tokens"] + r["completion_tokens"] for r in subset]
        by_side[side] = {
            "runs": len(subset),
            "passes": sum(1 for r in subset if r["verified"] and r["exit_code"] == 0 and not r["timed_out"]),
            "failures": sum(1 for r in subset if not r["verified"] or r["exit_code"] != 0 or r["timed_out"]),
            "median_ms": round(statistics.median(wall), 3) if wall else None,
            "p95_ms": round(p95(wall), 3) if wall else None,
            "median_peak_rss_kb": round(statistics.median(peak), 1) if peak else None,
            "max_peak_rss_kb": max(peak) if peak else None,
            "median_tokens": round(statistics.median(tokens), 1) if tokens else None,
            "total_tokens": sum(tokens),
            "median_calls": round(statistics.median([r["model_calls"] for r in subset]), 1) if subset else None,
        }
    return by_side


def markdown(real_records, fake_records, startup, real_summary, fake_summary):
    lines = []
    lines.append("# Step 5 benchmark: original vs Rattle\n")
    lines.append(f"Generated {time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())} on this machine.")
    lines.append(f"Model: `{MODEL}` via `{UPSTREAM}`, one local HTTPS bridge for both sides.\n")
    lines.append("## Method\n")
    lines.append("- Same model, same task prompts, same synthetic seed workspaces, same maxSteps/maxTokens.")
    lines.append("- Real phase: 4 tasks x 10 runs per side. Fake phase: fix-bug x 10 runs per side.")
    lines.append("- Side order alternated each repetition; the bridge serialises upstream calls with a minimum gap and retries 429/5xx.")
    lines.append("- Rattle used buddy-net; its memory is the sum of the buddy tree and the buddy-net tree.")
    lines.append("- Peak RSS is sampled from `/proc` across the whole process tree every 1 ms; child shells are included.")
    lines.append("- Only synthetic code generated below `/tmp` was sent. No private code, keys or environment values were sent.\n")
    lines.append("## Startup (`--version`, 10 runs)\n")
    lines.append("| side | median ms | p95 ms | failures |")
    lines.append("|---|---|---|---|")
    for side in ("original", "rattle"):
        row = startup[side]
        lines.append(f"| {side} | {row['median_ms']} | {row['p95_ms']} | {row['failures']}/{row['runs']} |")
    lines.append("\n## Real tasks\n")
    lines.append("| task | side | pass | median ms | p95 ms | failures | peak RSS median kB | peak RSS max kB | tokens median | calls median |")
    lines.append("|---|---|---|---|---|---|---|---|---|---|")
    for task in TASKS:
        for side in ("original", "rattle"):
            subset = [r for r in real_records if r["task"] == task["name"] and r["side"] == side]
            if not subset:
                continue
            s = summarize(subset)[side]
            lines.append(f"| {task['name']} | {side} | {s['passes']}/{s['runs']} | {s['median_ms']} | {s['p95_ms']} | {s['failures']} | {s['median_peak_rss_kb']} | {s['max_peak_rss_kb']} | {s['median_tokens']} | {s['median_calls']} |")
    lines.append("\n### Real totals\n")
    lines.append("| side | passes | failures | median ms | p95 ms | median peak RSS kB | total tokens |")
    lines.append("|---|---|---|---|---|---|---|")
    for side in ("original", "rattle"):
        s = real_summary[side]
        lines.append(f"| {side} | {s['passes']}/{s['runs']} | {s['failures']} | {s['median_ms']} | {s['p95_ms']} | {s['median_peak_rss_kb']} | {s['total_tokens']} |")
    lines.append("\n## Fake model (fix-bug)\n")
    lines.append("| side | pass | median ms | p95 ms | failures | peak RSS median kB | peak RSS max kB | tokens median | calls median |")
    lines.append("|---|---|---|---|---|---|---|---|---|")
    for side in ("original", "rattle"):
        s = fake_summary[side]
        lines.append(f"| {side} | {s['passes']}/{s['runs']} | {s['median_ms']} | {s['p95_ms']} | {s['failures']} | {s['median_peak_rss_kb']} | {s['max_peak_rss_kb']} | {s['median_tokens']} | {s['median_calls']} |")
    lines.append("\n## What is worse\n")
    lines.append("- Any row where Rattle's median, p95, peak RSS or token count is higher than the original's is a loss and is left in the table unchanged.")
    lines.append("- Real-model wall time is dominated by the model; the fake phase isolates startup, parsing, tool dispatch and loop overhead.")
    lines.append("- Rattle's tool catalog is smaller than the original's; both were given the same task prompts and the same write/test permissions, but their tool menus are not byte-identical.")
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--repeats", type=int, default=10)
    parser.add_argument("--fake-repeats", type=int, default=10)
    parser.add_argument("--tasks", default=",".join(t["name"] for t in TASKS))
    parser.add_argument("--skip-real", action="store_true")
    parser.add_argument("--skip-fake", action="store_true")
    parser.add_argument("--min-spacing-ms", type=int, default=1500)
    parser.add_argument("--sides", default="original,rattle")
    args = parser.parse_args()

    if not BUDDY.exists() or not BUDDY_NET.exists():
        raise SystemExit(f"missing {BUDDY} or {BUDDY_NET}")

    work = Path(tempfile.mkdtemp(prefix="buddy-step5-certs-"))
    certs = make_certs(work)
    ca, server_crt, server_key = certs
    log_dir = ROOT / "build" / "step5-logs"
    log_dir.mkdir(parents=True, exist_ok=True)

    selected = [t for t in TASKS if t["name"] in args.tasks.split(",")]
    sides = [side for side in ("original", "rattle") if side in args.sides.split(",")]
    startup = {
        "original": measure_startup("original", certs),
        "rattle": measure_startup("rattle", certs),
    }
    print("startup:", json.dumps(startup))

    real_records = []
    fake_records = []
    if not args.skip_real:
        bridge = Bridge(server_crt, server_key, UPSTREAM, min_spacing_ms=args.min_spacing_ms)
        try:
            for task in selected:
                for repeat in range(args.repeats):
                    order = ("original", "rattle") if repeat % 2 == 0 else ("rattle", "original")
                    for side in [side for side in order if side in sides]:
                        record = run_one(side, task, bridge, certs, MODEL, repeat, log_dir, TIMEOUT_REAL)
                        real_records.append(record)
                        print(f"real {task['name']} {side} #{repeat + 1}: pass={record['verified']} "
                              f"exit={record['exit_code']} {record['wall_ms']:.0f}ms "
                              f"peak={record['peak_rss_kb']}kB tokens={record['prompt_tokens'] + record['completion_tokens']}")
        finally:
            bridge.close()
    if not args.skip_fake:
        fake = FakeModel()
        bridge = Bridge(server_crt, server_key, fake.url, min_spacing_ms=0)
        try:
            task = next(t for t in TASKS if t["name"] == "fix-bug")
            for repeat in range(args.fake_repeats):
                order = ("original", "rattle") if repeat % 2 == 0 else ("rattle", "original")
                for side in [side for side in order if side in sides]:
                    record = run_one(side, task, bridge, certs, "fake-model", repeat, log_dir, TIMEOUT_FAKE)
                    fake_records.append(record)
                    print(f"fake {side} #{repeat + 1}: pass={record['verified']} "
                          f"exit={record['exit_code']} {record['wall_ms']:.0f}ms "
                          f"peak={record['peak_rss_kb']}kB tokens={record['prompt_tokens'] + record['completion_tokens']}")
        finally:
            bridge.close()
            fake.close()

    real_summary = summarize(real_records)
    fake_summary = summarize(fake_records)
    out = {
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "model": MODEL,
        "startup": startup,
        "real": real_records,
        "fake": fake_records,
        "realSummary": real_summary,
        "fakeSummary": fake_summary,
    }
    (ROOT / "bench" / "step5-results.json").write_text(json.dumps(out, indent=2))
    report = markdown(real_records, fake_records, startup, real_summary, fake_summary)
    # Keep the hand-written analysis in docs/13; the generated tables go to
    # build/ so a rerun cannot overwrite the protocol report.
    (ROOT / "build" / "step5-report.md").write_text(report)
    print(report)
    shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()
