#!/usr/bin/env python3
"""End-to-end tests for buddy-net.

No JavaScript and no external network. A local HTTPS server is created with a
test CA, then buddy-net is exercised through its loopback listener.
"""

import os
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BIN = Path(sys.argv[1]).resolve()
ROOT = Path(__file__).resolve().parent.parent
passed = 0
failed = 0


def ok(name, condition, detail=""):
    global passed, failed
    if condition:
        passed += 1
        print(f"ok   {name}")
    else:
        failed += 1
        print(f"FAIL {name}{(' — ' + detail) if detail else ''}")


def run(command, **kwargs):
    return subprocess.run(command, check=True, capture_output=True, text=True, **kwargs)


def make_certs(directory):
    ca_key = directory / "ca.key"
    ca_crt = directory / "ca.crt"
    server_key = directory / "server.key"
    server_csr = directory / "server.csr"
    server_crt = directory / "server.crt"
    expired_crt = directory / "expired.crt"
    san = directory / "san.ext"
    san.write_text(
        "subjectAltName=DNS:localhost\n"
        "basicConstraints=critical,CA:FALSE\n"
        "keyUsage=critical,digitalSignature,keyEncipherment\n"
        "extendedKeyUsage=serverAuth\n"
    )
    run(
        [
            "openssl", "req", "-x509", "-newkey", "rsa:2048", "-sha256", "-nodes",
            "-keyout", str(ca_key), "-out", str(ca_crt), "-days", "2",
            "-subj", "/CN=Buddy Net Test CA",
            "-addext", "basicConstraints=critical,CA:TRUE",
            "-addext", "keyUsage=critical,keyCertSign,cRLSign",
        ]
    )
    run(
        [
            "openssl", "req", "-newkey", "rsa:2048", "-sha256", "-nodes",
            "-keyout", str(server_key), "-out", str(server_csr),
            "-subj", "/CN=localhost",
        ]
    )
    run(
        [
            "openssl", "x509", "-req", "-in", str(server_csr),
            "-CA", str(ca_crt), "-CAkey", str(ca_key), "-CAcreateserial",
            "-out", str(server_crt), "-sha256", "-extfile", str(san),
        ]
    )
    run(
        [
            "openssl", "x509", "-req", "-in", str(server_csr),
            "-CA", str(ca_crt), "-CAkey", str(ca_key), "-CAserial", str(directory / "ca.srl"),
            "-out", str(expired_crt), "-sha256", "-extfile", str(san),
            "-not_before", "20200101000000Z", "-not_after", "20200102000000Z",
        ]
    )
    return ca_crt, server_crt, server_key, expired_crt


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    paths = []
    redirects = 0

    def log_message(self, *args):
        pass

    def do_GET(self):
        Handler.paths.append(self.path)
        if self.path == "/ok":
            self._body(200, b"ok")
        elif self.path == "/redirect":
            Handler.redirects += 1
            self.send_response(302)
            self.send_header("Location", "/redirect-target")
            self.send_header("Content-Length", "0")
            self.end_headers()
        elif self.path == "/redirect-target":
            self._body(200, b"followed")
        elif self.path == "/stream":
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(b"data: one\n\n")
            self.wfile.flush()
            time.sleep(0.6)
            self.wfile.write(b"data: two\n\n")
            self.wfile.flush()
            self.close_connection = True
        elif self.path == "/hang":
            time.sleep(3)
            self._body(200, b"late")
        elif self.path == "/long-stream":
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Connection", "close")
            self.end_headers()
            for index in range(8):
                self.wfile.write(f"data: {index}\n\n".encode())
                self.wfile.flush()
                time.sleep(0.15)
            self.close_connection = True
        elif self.path == "/truncated":
            self.send_response(200)
            self.send_header("Content-Type", "text/plain")
            self.send_header("Content-Length", "100")
            self.end_headers()
            self.wfile.write(b"short")
            self.wfile.flush()
            self.close_connection = True
        elif self.path == "/big":
            self._body(200, b"x" * 200_000)
        else:
            self._body(404, b"missing")

    def do_POST(self):
        Handler.paths.append(self.path)
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length)
        self._body(200, body)

    def _body(self, status, body):
        self.send_response(status)
        self.send_header("Content-Type", "text/plain")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address):
        pass


def start_server(cert, key):
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(certfile=str(cert), keyfile=str(key))
    server = Server(("127.0.0.1", 0), Handler)
    server.socket = context.wrap_socket(server.socket, server_side=True)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, port


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def start_proxy(extra, ports=(), env_extra=None, expect_listening=True):
    port = free_port()
    args = [str(BIN), "--listen", f"127.0.0.1:{port}"]
    for allowed in ports:
        args += ["--allow-port", str(allowed)]
    args += extra
    env = os.environ.copy()
    env.update(env_extra or {})
    process = subprocess.Popen(
        args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env
    )
    line = process.stdout.readline().strip() if expect_listening else ""
    if expect_listening:
        assert "listening on" in line, f"proxy did not start: {line} {process.stderr.read()}"
    return process, port


def stop(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def stop_server(server):
    server.shutdown()
    server.server_close()


def http_request(port, target, method="GET", body=b"", headers=None, timeout=6):
    host = target.split("://", 1)[1].split("/", 1)[0]
    lines = [f"{method} {target} HTTP/1.1", f"Host: {host}", "Connection: close"]
    for name, value in (headers or []):
        lines.append(f"{name}: {value}")
    if method in ("POST", "PUT", "PATCH"):
        lines.append(f"Content-Length: {len(body)}")
    request = ("\r\n".join(lines) + "\r\n\r\n").encode() + body
    with socket.create_connection(("127.0.0.1", port), timeout=timeout) as sock:
        sock.settimeout(timeout)
        sock.sendall(request)
        data = b""
        while True:
            chunk = sock.recv(65536)
            if not chunk:
                break
            data += chunk
    head, _, response_body = data.partition(b"\r\n\r\n")
    status = int(head.split(b" ", 2)[1])
    return status, head.decode("latin1"), response_body


def stream_request(port, target, timeout=6):
    host = target.split("://", 1)[1].split("/", 1)[0]
    request = (
        f"GET {target} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n"
    ).encode()
    with socket.create_connection(("127.0.0.1", port), timeout=timeout) as sock:
        sock.settimeout(timeout)
        started = time.monotonic()
        sock.sendall(request)
        data = b""
        while b"\r\n\r\n" not in data:
            data += sock.recv(4096)
        head, _, body = data.partition(b"\r\n\r\n")
        first = time.monotonic() - started
        while True:
            chunk = sock.recv(65536)
            if not chunk:
                break
            body += chunk
        total = time.monotonic() - started
    return int(head.split(b" ", 2)[1]), body, first, total


def rss(pid, key):
    try:
        for line in Path(f"/proc/{pid}/status").read_text().splitlines():
            if line.startswith(key + ":"):
                return line.split()[1] + " kB"
    except FileNotFoundError:
        pass
    return "unknown"


with tempfile.TemporaryDirectory() as temporary:
    directory = Path(temporary)
    ca_crt, server_crt, server_key, expired_crt = make_certs(directory)
    valid_server, valid_port = start_server(server_crt, server_key)
    expired_server, expired_port = start_server(expired_crt, server_key)

    try:
        proxy, proxy_port = start_proxy(["--ca-file", str(ca_crt), "--allow", "localhost", "--allow", "127.0.0.1"], ports=[valid_port, expired_port])
        idle = rss(proxy.pid, "VmRSS")

        status, _, body = http_request(proxy_port, f"https://localhost:{valid_port}/ok")
        ok("valid certificate: request succeeds", status == 200 and body == b"ok", f"{status} {body[:40]!r}")

        status, head, _ = http_request(proxy_port, f"https://localhost:{valid_port}/redirect")
        ok("redirect is returned, not followed", status == 302 and "location: /redirect-target" in head.lower(), f"{status} {head[:200]}")
        ok("redirect target was never requested", Handler.paths.count("/redirect-target") == 0, str(Handler.paths[-5:]))

        status, _, _ = http_request(proxy_port, "https://example.com/")
        ok("blocked host is refused", status == 403, str(status))

        status, _, _ = http_request(proxy_port, f"https://127.0.0.1:{valid_port}/ok")
        ok("wrong hostname is refused", status == 502, str(status))

        status, _, _ = http_request(proxy_port, f"https://localhost:{expired_port}/ok")
        ok("expired certificate is refused", status == 502, str(status))

        status, _, body = http_request(
            proxy_port, f"https://localhost:{valid_port}/echo", method="POST", body=b"hello"
        )
        ok("request body is forwarded", status == 200 and body == b"hello", f"{status} {body!r}")

        status, _, _ = http_request(
            proxy_port,
            f"https://localhost:{valid_port}/echo",
            method="POST",
            body=b"x" * 20,
        )
        ok("normal body under the limit passes", status == 200, str(status))

        status, _, _ = http_request(
            proxy_port,
            f"https://localhost:{valid_port}/ok",
            method="CONNECT",
        )
        ok("CONNECT is refused", status == 403, str(status))

        status, _, _ = http_request(
            proxy_port,
            f"https://localhost:{valid_port}/ok",
            headers=[("Transfer-Encoding", "chunked")],
        )
        ok("Transfer-Encoding is refused", status == 400, str(status))

        status, _, _ = http_request(
            proxy_port,
            f"https://localhost:{valid_port}/ok",
            headers=[("Content-Length", "0"), ("Content-Length", "1")],
        )
        ok("duplicate Content-Length is refused", status == 400, str(status))

        status, body, first, total = stream_request(proxy_port, f"https://localhost:{valid_port}/stream")
        ok("streamed data arrives before the reply ends", status == 200 and first < 0.4 and total > 0.5 and b"data: one" in body and b"data: two" in body, f"status={status} first={first:.3f}s total={total:.3f}s")

        peak = rss(proxy.pid, "VmHWM")
        stop(proxy)
    finally:
        stop_server(valid_server)
        stop_server(expired_server)

    # A proxy without the test CA must reject the same server.
    valid_server, valid_port2 = start_server(server_crt, server_key)
    try:
        proxy, proxy_port = start_proxy(["--allow", "localhost"], ports=[valid_port2])
        status, _, _ = http_request(proxy_port, f"https://localhost:{valid_port2}/ok")
        ok("untrusted certificate is refused", status == 502, str(status))
        stop(proxy)
    finally:
        stop_server(valid_server)

    # Proxy environment variables must be ignored.
    valid_server, valid_port3 = start_server(server_crt, server_key)
    try:
        proxy, proxy_port = start_proxy(
            ["--ca-file", str(ca_crt), "--allow", "localhost"],
            ports=[valid_port3],
            env_extra={
                "HTTP_PROXY": "http://127.0.0.1:1",
                "HTTPS_PROXY": "http://127.0.0.1:1",
                "ALL_PROXY": "http://127.0.0.1:1",
                "NO_PROXY": "",
            },
        )
        status, _, body = http_request(proxy_port, f"https://localhost:{valid_port3}/ok")
        ok("proxy environment variables are ignored", status == 200 and body == b"ok", f"{status}")
        stop(proxy)
    finally:
        stop_server(valid_server)

    # Request size limit.
    valid_server, valid_port4 = start_server(server_crt, server_key)
    try:
        proxy, proxy_port = start_proxy(
            ["--ca-file", str(ca_crt), "--allow", "localhost", "--max-request-bytes", "10"],
            ports=[valid_port4],
        )
        status, _, _ = http_request(
            proxy_port,
            f"https://localhost:{valid_port4}/echo",
            method="POST",
            body=b"x" * 20,
        )
        ok("request size limit is enforced", status == 413, str(status))
        stop(proxy)
    finally:
        stop_server(valid_server)

    # Response size limit.
    valid_server, valid_port5 = start_server(server_crt, server_key)
    try:
        proxy, proxy_port = start_proxy(
            ["--ca-file", str(ca_crt), "--allow", "localhost", "--max-response-bytes", "1000"],
            ports=[valid_port5],
        )
        status, _, body = http_request(proxy_port, f"https://localhost:{valid_port5}/big")
        ok("response size limit is enforced", status == 200 and len(body) < 200_000, f"status={status} bytes={len(body)}")
        stop(proxy)
    finally:
        stop_server(valid_server)

    # Timeout.
    valid_server, valid_port6 = start_server(server_crt, server_key)
    try:
        proxy, proxy_port = start_proxy(
            ["--ca-file", str(ca_crt), "--allow", "localhost", "--timeout-ms", "500"],
            ports=[valid_port6],
        )
        started = time.monotonic()
        status, _, _ = http_request(proxy_port, f"https://localhost:{valid_port6}/hang", timeout=6)
        elapsed = time.monotonic() - started
        ok("timeout ends the request", status in (502, 504) and elapsed < 2.0, f"status={status} elapsed={elapsed:.2f}s")
        stop(proxy)
    finally:
        stop_server(valid_server)

    # Allowlist from a config file, not from --allow.
    valid_server, valid_port7 = start_server(server_crt, server_key)
    config = directory / "buddy.config.json"
    config.write_text(
        '{"gateways":{"test":{"enabled":true,"baseUrl":"https://localhost/v1"}}}'
    )
    try:
        proxy, proxy_port = start_proxy(
            ["--config", str(config), "--ca-file", str(ca_crt)],
            ports=[valid_port7],
        )
        status, _, body = http_request(proxy_port, f"https://localhost:{valid_port7}/ok")
        ok("allowed hosts come from the config", status == 200 and body == b"ok", f"{status}")
        stop(proxy)
    finally:
        stop_server(valid_server)

    # A long stream must keep going while chunks arrive, even when the idle
    # deadline is shorter than the total duration.
    valid_server, valid_port9 = start_server(server_crt, server_key)
    try:
        proxy, proxy_port = start_proxy(
            ["--ca-file", str(ca_crt), "--allow", "localhost", "--timeout-ms", "500"],
            ports=[valid_port9],
        )
        status, body, first, total = stream_request(proxy_port, f"https://localhost:{valid_port9}/long-stream")
        ok("long stream continues while data arrives", status == 200 and body.count(b"data:") == 8 and total > 0.9, f"status={status} chunks={body.count(b'data:')} total={total:.2f}s")
        stop(proxy)
    finally:
        stop_server(valid_server)

    # A truncated upstream reply reaches the client short; the core parser is
    # what turns that into an error (covered by the Rattle tests).
    valid_server, valid_port10 = start_server(server_crt, server_key)
    try:
        proxy, proxy_port = start_proxy(
            ["--ca-file", str(ca_crt), "--allow", "localhost"],
            ports=[valid_port10],
        )
        status, _, body = http_request(proxy_port, f"https://localhost:{valid_port10}/truncated")
        ok("truncated upstream is delivered short, not padded", status == 200 and len(body) < 100, f"status={status} bytes={len(body)}")
        stop(proxy)
    finally:
        stop_server(valid_server)

    # Port 443 only by default.
    valid_server, valid_port8 = start_server(server_crt, server_key)
    try:
        proxy, proxy_port = start_proxy(["--ca-file", str(ca_crt), "--allow", "localhost"], ports=[])
        status, _, _ = http_request(proxy_port, f"https://localhost:{valid_port8}/ok")
        ok("a non-443 port is refused by default", status == 403, str(status))
        stop(proxy)
    finally:
        stop_server(valid_server)

    print(f"\nsummary: {passed} passed, {failed} failed")
    print(f"memory: idle {idle}, peak {peak}")
    sys.exit(0 if failed == 0 else 1)
