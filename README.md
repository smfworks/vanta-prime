# Vanta Prime

Vanta Prime is a local-first, secure-by-default autonomous agent platform built by **SMF Works**. It is an original codebase written for Linux first, licensed MIT (`Copyright (c) 2026 SMF Works`).

## What is here today (Phase 1)

- `@vanta-prime/policy` — the security core.
  - Twelve capability selectors (`filesystem.readWorkspace`, `filesystem.writeWorkspace`, `shell.localExec`, `backends.docker`, `backends.ssh`, `network.outboundHttp`, `subagents.spawn`, `skills.selfModify`, `scheduler.cronWrite`, `channels.externalSend`, `acp.remoteTransport`, `memory.autoPersist`). Every selector is **OFF** on a fresh install.
  - Per-capability HITL approval mode (`ask` or `allow`); a disabled capability is always `deny`.
  - Fail-closed `PolicyEngine`. Built-in hooks run in priority order: capability gate (0), workspace confinement (10), outbound network allowlist (15), secret redaction (20), destructive shell interceptor (30). A hook that throws or times out blocks the tool call.
  - Workspace confinement resolves symlinks and blocks credential files (`.env`, `*.pem`, `*.key`, `id_rsa*`, `.ssh/*`, `.aws/credentials`, `.config/gcloud/*`, configurable).
  - Secret scrubbing for API keys, bearer tokens, GitHub/OpenAI/Slack tokens and private key blocks before tool output reaches model context.
  - Hash-chained SQLite audit log (`prev_hash` → `entry_hash`) with `verifyChain()` tamper detection.
  - Regulatory Mode citation verifier (`[SRC-###]` handles, fail-closed hold when no validated sources exist).
- `@vanta-prime/gateway` — a loopback-only (`127.0.0.1:4110`) WebSocket JSON-RPC 2.0 control plane with bearer-token auth, persisted settings (`<workspace>/settings.json`, mode `0600`), policy test calls, regulatory verification and audit inspection.

Later phases (not yet built): Validated Source Registry and retrieval pipeline, skills and memory, execution backends and subagents, cron scheduler, ACP server, Black & Electric Blue Operator Console, provider runtime and tool loop.

## Quickstart

Requires Node.js 22+ and pnpm 9+.

```bash
pnpm install
pnpm -r build
pnpm test
```

Start the gateway (defaults to `ws://127.0.0.1:4110`, workspace `./workspace`):

```bash
VANTA_WORKSPACE=./workspace pnpm dev:gateway
```

If `VANTA_GATEWAY_TOKEN` is unset, an ephemeral token is generated and written to `<workspace>/.gateway-token` (mode `0600`). Every connection must present `Authorization: Bearer <token>` or `?token=<token>`.

RPC methods: `ping`, `system.status`, `settings.get`, `settings.setCapability`, `settings.update`, `policy.testToolCall`, `regulatory.verify`, `audit.tail`, `audit.verify`.

## Security posture

Security is enforced at runtime, never only by prompting the model. No capability is enabled until an operator explicitly turns it on. Changes persist to `<workspace>/settings.json`. Operator events are broadcast to connected clients as `settingsChanged` notifications.

## Layout

```
packages/
  policy/    @vanta-prime/policy    settings, hooks, audit log, regulatory verifier
  gateway/   @vanta-prime/gateway   loopback WS JSON-RPC control plane
```

## License

MIT — Copyright (c) 2026 SMF Works. See `LICENSE`.
