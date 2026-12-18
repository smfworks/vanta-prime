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
- `@vanta-prime/sources` — the Validated Source Registry (`<workspace>/sources.db`). Ingests approved text/JSON files with SHA-256 provenance, chunks them with Markdown heading paths and line ranges, indexes them in SQLite FTS5 (bm25 ranking, sanitized queries) and verifies stored-chunk integrity.
- `@vanta-prime/runtime` — provider-agnostic inference (OpenAI-compatible provider), a policy-gated tool loop with secret redaction and HITL approval hooks, and the 4-stage **Regulatory Mode** pipeline: constrained registry retrieval → grounded generation at temperature 0 → deterministic citation/coverage/entailment verification with repair loops → appended citation manifest plus an exportable `<filename>.citations.json`.
- `@vanta-prime/skills` — disk-backed skill registry in the agentskills.io layout (`workspace/skills/<name>/SKILL.md`), progressive disclosure (name/description indexed at startup, body loaded on demand), schema validation, and policy-gated `saveSkill` (`skills.selfModify`, OFF by default).
- `@vanta-prime/memory` — append-only JSONL transcripts (`workspace/sessions/<id>.jsonl`), `MEMORY.md`, dated notes, and a SQLite FTS5 index with sanitized queries. Durable note writes are gated by `memory.autoPersist`.
- `@vanta-prime/backends` — `LocalBackend` (confined cwd, stripped env, 30s default timeout), `DockerBackend` (ephemeral container, bind-mounted workspace, `--network=none` default, read-only rootfs, all capabilities dropped, 512MB / 1 vCPU caps), `SshBackend` (quoted remote commands, base64 file writes, confined remote paths), and `SubagentManager` (isolated `subagents/<run-id>/` workspaces, spawn and backend capability gates, capability snapshot taken at spawn so children cannot escalate later).

Later phases (not yet built): cron scheduler, ACP server, Black & Electric Blue Operator Console.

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
  sources/   @vanta-prime/sources   validated source registry, chunking, FTS5 retrieval
  runtime/   @vanta-prime/runtime   providers, tool loop, Regulatory Mode pipeline
  skills/    @vanta-prime/skills    SKILL.md loader/validator, policy-gated self-modify
  memory/    @vanta-prime/memory    JSONL transcripts, MEMORY.md, FTS5 session search
  backends/  @vanta-prime/backends  local/docker/ssh execution + subagent manager
```

## Regulatory Mode

When `regulatory.enabled` is set, `AgentRuntime.runTurn` routes the turn through `RegulatoryPipeline` instead of the tool loop:

1. Retrieval is restricted to the Validated Source Registry (no web, no memory notes). Zero matches returns a deterministic abstention without calling the model.
2. Retrieved passages are labeled `[SRC-001]`, `[SRC-002]`, ... in a per-turn handle map that records source id, title, version, location, provenance SHA-256 and retrieval timestamp. The model is invoked at `temperature: 0`.
3. A deterministic gate checks handle existence, sentence-level citation coverage and lexical entailment (overlap threshold 0.3 by default; an optional `entailmentVerifier` hook can supply model-based judging). Failures trigger up to two repair prompts; after that the draft is replaced by a `VERIFICATION_FAILED` diagnostic.
4. Verified answers get a `Validated Sources & Citations` table and a structured manifest. Use `exportCitationsManifest(targetPath, manifest)` to write `<targetPath>.citations.json`.

## License

MIT — Copyright (c) 2026 SMF Works. See `LICENSE`.
