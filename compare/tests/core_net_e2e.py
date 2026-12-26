#!/usr/bin/env python3
"""End-to-end: Rattle core -> buddy-net -> TLS server -> JSON reply."""
import http.server
import json
import os
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def make_cert(directory):
    ca_key = directory / "ca.key"
    ca_crt = directory / "ca.crt"
    server_key = directory / "server.key"
    server_csr = directory / "server.csr"
    server_crt = directory / "server.crt"
    san = directory / "san.ext"
    san.write_text(
        "subjectAltName=DNS:localhost\n"
        "basicConstraints=critical,CA:FALSE\n"
        "keyUsage=critical,digitalSignature,keyEncipherment\n"
        "extendedKeyUsage=serverAuth\n"
    )
    commands = [
        ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-sha256", "-nodes",
         "-keyout", str(ca_key), "-out", str(ca_crt), "-days", "2",
         "-subj", "/CN=Buddy Core Test CA",
         "-addext", "basicConstraints=critical,CA:TRUE",
         "-addext", "keyUsage=critical,keyCertSign,cRLSign"],
        ["openssl", "req", "-newkey", "rsa:2048", "-sha256", "-nodes",
         "-keyout", str(server_key), "-out", str(server_csr),
         "-subj", "/CN=localhost"],
        ["openssl", "x509", "-req", "-in", str(server_csr),
         "-CA", str(ca_crt), "-CAkey", str(ca_key), "-CAcreateserial",
         "-out", str(server_crt), "-sha256", "-extfile", str(san)],
    ]
    for command in commands:
        subprocess.run(command, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return ca_crt, server_crt, server_key


class Handler(http.server.BaseHTTPRequestHandler):
    seen = {}

    def log_message(self, *_args):
        pass

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length)
        Handler.seen = {"path": self.path, "host": self.headers.get("Host", ""), "body": body}
        content = json.dumps({"tool": "finish", "result": "ready"})
        payload = {
            "choices": [{"message": {"role": "assistant", "content": content}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 10, "completion_tokens": 2, "total_tokens": 12},
        }
        raw = json.dumps(payload).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


def start_tls_server(cert, key):
    port = free_port()
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(certfile=str(cert), keyfile=str(key))
    server.socket = context.wrap_socket(server.socket, server_side=True)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, port


def start_proxy(binary, cert, upstream_port):
    port = free_port()
    process = subprocess.Popen(
        [str(binary), "--listen", f"127.0.0.1:{port}", "--ca-file", str(cert),
         "--allow", "localhost", "--allow-port", str(upstream_port)],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
    )
    deadline = time.time() + 5
    while time.time() < deadline:
        line = process.stdout.readline()
        if "listening" in line:
            return process, port
        if process.poll() is not None:
            raise RuntimeError(f"buddy-net exited: {line}")
    raise RuntimeError("buddy-net did not start")


def run_buddy(binary, config, cwd):
    return subprocess.run(
        [str(binary), "ask", "Reply with the single word: ready"],
        cwd=cwd,
        env={**os.environ, "BUDDY_CONFIG": str(config), "BUDDY_MAX_STEPS": "1"},
        capture_output=True, text=True, timeout=60,
    )


def main():
    buddy = Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / "build/native/buddy")
    proxy_bin = Path(sys.argv[2] if len(sys.argv) > 2 else ROOT / "buddy-next/rust/buddy-net/target/release/buddy-net")
    with tempfile.TemporaryDirectory() as raw:
        work = Path(raw)
        ca_crt, server_crt, server_key = make_cert(work)
        server, upstream_port = start_tls_server(server_crt, server_key)
        proxy, proxy_port = start_proxy(proxy_bin, ca_crt, upstream_port)
        empty = work / "empty"
        empty.mkdir()
        config = work / "config.json"
        config.write_text(json.dumps({
            "gatewayOrder": ["test"],
            "gateways": {"test": {
                "enabled": True,
                "baseUrl": f"https://localhost:{upstream_port}/v1",
                "models": ["test-model"],
                "ctxLimit": 32000,
            }},
            "net": {"proxyUrl": f"http://127.0.0.1:{proxy_port}"},
            "agent": {"maxSteps": 1, "maxTokens": 32},
        }))
        result = run_buddy(buddy, config, empty)
        checks = [
            ("buddy exits zero", result.returncode == 0),
            ("reply contains ready", "ready" in result.stdout),
            ("absolute-form request reached TLS server", Handler.seen.get("path") == "/v1/chat/completions"),
            ("Host header is the upstream", Handler.seen.get("host", "").startswith("localhost:")),
            ("request carried the prompt", b"Reply with the single word" in Handler.seen.get("body", b"")),
        ]
        for name, passed in checks:
            print(("ok   " if passed else "FAIL ") + name)
        if not all(passed for _, passed in checks):
            print(result.stdout)
            print(result.stderr)
            return 1

        proxy.terminate()
        try:
            proxy.wait(timeout=2)
        except subprocess.TimeoutExpired:
            proxy.kill()
        down = run_buddy(buddy, config, empty)
        ok = down.returncode != 0 and "buddy-net is not reachable" in (down.stdout + down.stderr)
        print(("ok   " if ok else "FAIL ") + "a down buddy-net is named in the error")
        server.shutdown()
        return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
