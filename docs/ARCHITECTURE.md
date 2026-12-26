# Architecture

Buddy Code has two languages and one reference implementation:

```
buddy (Rattle core, buddy-next/rattle/core/src)
  │  plain HTTP/1.1 on 127.0.0.1
  ▼
buddy-net (Rust, buddy-next/rust/buddy-net/)
  │  HTTPS, certificate and hostname verification
  ▼
model gateway
```

- `buddy-next/rattle/core/` is the agent: ReAct loop, protocol, tools, policy, diff, plan,
  repo map, shell boundary, proofs and specs. HTTPS gateways are sent to
  buddy-net in absolute form; the core contains no TLS and adds no foreign
  declarations beyond the six in `buddy-next/rattle/core/src/os.rt`.
- `buddy-next/rust/buddy-net/` is the Rust helper that owns TLS and streaming. It is implemented in
  `buddy-next/rust/buddy-net/`; its contract and measurements are in `buddy-next/rust/buddy-net/README.md`: loopback only,
  certificate verification, allowlist from the configuration, no redirects,
  no system proxy variables, no secret logging.
- `buddy-js/` is the unchanged JavaScript implementation. It is the test and
  benchmark oracle, not a runtime dependency of the core.
- `compare/tests/`, `compare/bench/`, `buddy-next/scripts/` hold the cross-implementation harness,
  measurements and build tooling.

Build status: the Rattle executable is **unproved** because it calls foreign
code; every Rattle module theorem is proved. The pre-move baseline is in
`docs/baseline.md`.
