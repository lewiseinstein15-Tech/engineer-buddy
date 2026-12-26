# buddy-net — the Rust network helper

Status: **implemented in step 3**. The Rattle core speaks plain HTTP/1.1 to
this process; `buddy-net` performs the HTTPS request and streams the response
back. No DuckAI adapter exists or is planned here.

## Contract

- Listens on `127.0.0.1` only and rejects non-loopback peers.
- Verifies the certificate chain and hostname with `rustls`; system roots by
  default, an explicit `--ca-file` for tests. No plaintext fallback.
- Allows only the hosts named by the configuration (`--allow` repeated, or the
  gateway hosts read from `--config`). No wildcard.
- Allows port 443 only; a test port is opt-in (`--allow-port`).
- **Does not follow redirects.** A 3xx is returned to the caller unchanged.
- **Does not read `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` or `NO_PROXY`.**
  `ureq`'s environment lookup is disabled and the process connects directly.
- Rejects `CONNECT`, `Transfer-Encoding`, duplicate `Content-Length`, and
  bodies over `--max-request-bytes`.
- Never logs headers, bodies, tokens or URLs with query strings. Errors are
  redacted.
- Streams response bytes to the client as they arrive, so SSE works.
- Timeouts: connect, read, write and an idle deadline that resets whenever
  data arrives; size caps for request and response bodies. A long stream is
  not cut off while it is still producing data.

## Build and test

```bash
cd net
cargo build --release --locked          # -> buddy-next/rust/buddy-net/target/release/buddy-net
../buddy-next/scripts/net-test.sh                  # builds, then 21 end-to-end checks
```

`Cargo.lock` is committed. Dependencies: `ureq` 2.12 (rustls backend),
`rustls` 0.23 with the `ring` provider, `rustls-native-certs`,
`rustls-pemfile`, and `serde_json`.

`buddy-next/scripts/core-net-test.sh` adds a full core -> buddy-net -> local TLS test
when the Rattle binary has been built. The unit/e2e tests use a generated
test CA and a local Python HTTPS server. They cover a
valid certificate, an untrusted certificate, a wrong hostname, an expired
certificate, a redirect (returned, not followed), a blocked host, proxy
environment variables, streamed chunks arriving before the reply ends, request
and response size limits, a timeout, an allowlist read from the config, and the
default refusal of non-443 ports, a long stream that keeps arriving, and a
truncated upstream body. They use no external network and no JavaScript.

Measured on this machine: idle RSS about **3.5 MiB**, peak RSS about
**4.7 MiB**; release binary about **3.3 MB**.

## Rattle side

`buddy-next/rattle/core/src/http.rt` gains `Client::with_proxy` and sends absolute-form requests
to `http://127.0.0.1:<port>`. No TLS, no new axioms: the existing TCP client and
the six `os.rt` declarations are unchanged.

## Config

`--config PATH` reads a Buddy JSON config. It collects `https://` hosts from
every `gateways[*].baseUrl` and every string in `net.allowHosts`. `--allow`
adds a host explicitly. An empty allowlist starts the proxy but refuses every
request with 403.
