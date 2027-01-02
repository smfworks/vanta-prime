# Vanta Prime

[![CI](https://github.com/smfworks/vanta-prime/actions/workflows/ci.yml/badge.svg)](https://github.com/smfworks/vanta-prime/actions/workflows/ci.yml)

<p align="center">
  <img src="docs/assets/vanta-prime-hero.jpg" alt="Vanta Prime by SMF Works: a matte black sphere above a glowing blue pedestal, with pillars for local-first Linux native, secure-by-default, and autonomous agents." width="100%">
</p>

> [!WARNING]
> **Early development — not yet suited for regular use.** Vanta Prime (`v0.1.2`) is an active, pre-release proof of concept. The 1.0 RPC, plugin SDK, and skill schema contracts are frozen in [docs/api-stability-1.0.md](docs/api-stability-1.0.md); storage layout, CLI ergonomics, and capability defaults may still change. Treat it as a reference design and testbed for autonomous-agent security, not production software. The internal pre-release security review is in [docs/security-review-1.0.md](docs/security-review-1.0.md).

Vanta Prime is a local-first, Linux-native autonomous AI agent control plane built from scratch by **SMF Works** — not a fork, wrapper, or add-on. It runs on your own machine, starts locked down with all 19 capabilities **OFF** (deny-by-default), and enforces every privilege at runtime rather than by prompting the model.

Today it pairs any OpenAI-compatible model provider (configured via secret references in `settings.json`, never plaintext keys) with a loopback-only gateway, a fail-closed policy engine, an independent verification and bounded self-healing gate (`@vanta-prime/verify`), provenance-aware snapshots and rollback, isolated Docker defender subagents with a verified kill switch, hash-chained audit logging with tamper lockdown, a validated source registry for citation-verified **Regulatory Mode**, disk skills, searchable session memory, a cron scheduler, Persistent Mode with a durable task ledger and per-round `SnapshotStore` checkpoints, Recursive Agent Improvement with hash-bound evidence, suggest-only lessons, sandboxed probes, and human-gated promotion, declarative `*.vanta.yaml` workflows, git worktree-per-run isolation with diff-first remote push, a complete stdio ACP server for IDEs, an operator CLI (`vanta`), and a React Operator Console.

## Operator Console

The [multi-bot console](docs/multi-bot.md) pairs agent profiles with scoped conversations, workflows and automations. See [upgrading an existing workspace](docs/bot-migration.md), [moving bot configurations](docs/bot-bundles.md) and [accessibility and keyboard navigation](docs/ui-accessibility.md).

The Black & Electric Blue Operator Console at first run: 0/17 capabilities online, 0 validated sources, 0 scheduled jobs, and 0 audit events.

<p align="center">
  <img src="docs/assets/vanta-prime-console.jpg" alt="Vanta Prime Operator Console in its empty state: Gateway Online, Regulatory Off, capability cards all off and marked STANDBY, and empty Operator Stream, Validated Sources, Scheduled Jobs, and Policy Audit Trail panels." width="64%">
</p>

## Live end-to-end run

A manual run on 2026-12-20 exercised the full operator loop: enable `filesystem.readWorkspace` in `ask` mode, let a real model request `fs_read`, approve it in the console, and verify the audit chain. See [docs/e2e-demo-run.md](docs/e2e-demo-run.md) for the record and screenshots.

## Agent capabilities at present

Every privilege is a named capability selector. All nineteen start **OFF** on a fresh install. An operator turns each one on and chooses whether the agent must ask before each use (`ask`) or may use it directly (`allow`). A disabled capability is always `deny`.

| Capability selector | What it lets the agent do | Risk | Default approval |
| --- | --- | --- | --- |
| `filesystem.readWorkspace` | Read files strictly inside the active workspace root. | low | allow |
| `filesystem.writeWorkspace` | Create or modify files strictly inside the active workspace root. | medium | ask |
| `filesystem.deleteWorkspace` | Delete single regular files strictly inside the active workspace root. Never recursive and never follows symlinks. | high | ask |
| `shell.localExec` | Execute shell commands on the local backend. | high | ask |
| `backends.docker` | Provision isolated Docker containers for execution and subagents. | medium | ask |
| `backends.ssh` | Run commands and transfer files on registered remote hosts. | high | ask |
| `network.outboundHttp` | Make outbound HTTP/S requests, restricted by the domain allowlist when set. | medium | ask |
| `browser.automation` | Navigate and interact with allowlisted web pages in an isolated Chromium context. | high | ask |
| `subagents.spawn` | Delegate work to isolated child agents. | medium | ask |
| `skills.selfModify` | Create or refine `SKILL.md` files on disk. | medium | ask |
| `scheduler.cronWrite` | Create, edit, or delete scheduled jobs. | medium | ask |
| `channels.externalSend` | Deliver messages and reports to external channels. | high | ask |
| `acp.remoteTransport` | Expose the ACP server beyond local stdio over WebSocket/HTTP. | high | ask |
| `memory.autoPersist` | Write durable notes to `MEMORY.md` and the notes directory. | low | allow |
| `vcs.local` | Create, inspect, commit, and remove isolated run worktrees without mutating the primary checkout. | medium | ask |
| `vcs.remotePush` | Push a run branch to a remote after a diff-first preview. Always requires explicit human approval. | high | ask |
| `media.generate` | Generate image, audio, or video artifacts through a declared media provider and persist provenance sidecars. | medium | ask |
| `desk.observe` | Observe the desktop through Vanta Desk and inspect its readiness and audit integrity. | medium | ask |
| `desk.control` | Request pointer, keyboard, and window actions through Vanta Desk. Each action still needs a human decision on its Approval Card. | high | ask |

## What exists today (Phases 0–7)

Phase 0 established the loopback gateway, default-off capabilities, and the hash-chained audit log. Phases 1–7 add the packages below. Phase 4.5 Recursive Agent Improvement is documented separately after this list.

## Packages

- `@vanta-prime/policy` — the security core.
  - Nineteen capability selectors (see the table above). Every selector is **OFF** on a fresh install.
  - Per-capability HITL approval mode (`ask` or `allow`); a disabled capability is always `deny`.
  - Fail-closed `PolicyEngine`. Built-in hooks run in priority order: capability gate (0), workspace confinement (10), outbound network allowlist (15), secret redaction (20), destructive shell interceptor (30). A hook that throws or times out blocks the tool call.
  - Workspace confinement resolves symlinks and blocks credential files (`.gateway-token`, `.env`, `*.pem`, `*.key`, `id_rsa*`, `.ssh/*`, `.aws/credentials`, `.config/gcloud/*`, configurable).
  - Secret scrubbing for API keys, bearer tokens, GitHub/OpenAI/Slack tokens, private key blocks, and exact configured secrets such as the gateway token before tool output reaches model context.
  - Hash-chained SQLite audit log (`prev_hash` → `entry_hash`, including row `id`) with an external mode-`0600` anchor and periodic checkpoints so `verifyChain()` detects tampering and tail truncation.
  - Regulatory Mode citation verifier (`[SRC-###]` handles, fail-closed hold when no validated sources exist).
- `@vanta-prime/gateway` — a loopback-only (`127.0.0.1:18789`) WebSocket JSON-RPC 2.0 control plane with bearer-token auth, persisted settings (`<workspace>/settings.json`, mode `0600`), policy test calls, regulatory verification, audit inspection, and read-only `evidence.list` / `evidence.get` / `evidence.verify` RPCs. Failure paths persist scrubbed, hash-bound evidence bundles under `<workspace>/verify/evidence/` and anchor `EVIDENCE_RECORDED` in the audit chain. `vanta evidence list|get|verify` reads those bundles. Suggest-only lessons are stored in `@vanta-prime/improve` and exposed through `improve.lessons.*` RPCs plus `vanta improve lessons list|search|get|archive`. Sandboxed probes run through `improve.probe.*` RPCs plus `vanta improve probes list|status|kill|kill-all`. Scoped candidates are proposed through `improve.candidates.*` RPCs plus `vanta improve candidates list|get|reject`. Deterministic promotion, shadow/canary rollout, and snapshot rollback are exposed through `improve.promotions.*` RPCs plus `vanta improve promotions list|get|promote|rollback`.
- `@vanta-prime/improve` — a content-addressed SQLite lessons library (`<workspace>/improve/lessons.db`), a sandboxed probe runner, a scoped candidate store (`<workspace>/improve/candidates/`), and a promotion manager (`<workspace>/improve/promotions/`). Every lesson is suggest-only, cites at least one verified evidence hash, and is returned as untrusted advisory data. Recording or archiving a lesson requires a verified self-modify ticket, a snapshot provenance anchor, and an audit event. Thin or tampered evidence is rejected. Probes copy a secret-stripped workspace into an OS temp staging directory, compare baseline versus candidate fixtures, persist records under `<workspace>/improve/probes/`, and never write candidate patches to the live workspace. The `local` profile runs probes sequentially (`concurrencySlots = 1`). Docker isolation fails closed when the Docker backend is unavailable. Integrity lockdown and the probe kill switch abort in-flight probes immediately. Candidates may target only skill files, skill resources, memory notes, non-security prompt text, or additive tighten-only verify check proposals. Each candidate is validated, may retry once, and falls back to the prior baseline with an `IMPROVE_CANDIDATE_FALLBACK` audit event after a second failure. Promotion is deterministic: a candidate may enter `"shadow"` only after a passed zero-regression probe, a `VERIFY_PASS` self-modify gate, and explicit human/operator approval. An optional model judge can veto and can never approve. Shadow writes capture a pre-promotion `SnapshotStore` snapshot, run `Verifier.postCheck`, and auto-roll back on regression or post-check failure (`IMPROVE_AUTO_ROLLBACK`). Clean shadow runs finalize to `"promoted"` (`IMPROVE_PROMOTION_FINALIZED`). Declining a candidate records `"no_change"` and leaves the trusted baseline untouched.
- `@vanta-prime/sources` — the Validated Source Registry (`<workspace>/sources.db`). Ingests approved text/JSON files with SHA-256 provenance, chunks them with Markdown heading paths and line ranges, indexes them in SQLite FTS5 (bm25 ranking, sanitized queries) and verifies stored-chunk integrity.
- `@vanta-prime/runtime` — provider-agnostic inference (OpenAI-compatible provider), a policy-gated tool loop with secret redaction and HITL approval hooks, and the 4-stage **Regulatory Mode** pipeline: constrained registry retrieval → grounded generation at temperature 0 → deterministic citation/coverage/entailment verification with repair loops → appended citation manifest plus an exportable `<filename>.citations.json`.
- `@vanta-prime/skills` — disk-backed skill registry in the agentskills.io layout (`<root>/<name>/SKILL.md` plus optional `references/`, `scripts/`, and `assets/`), progressive disclosure (name/description indexed at startup, body loaded on demand), schema validation, confined skill-resource reads, and policy-gated `saveSkill` (`skills.selfModify`, OFF by default). Discovery walks four roots from lowest to highest precedence: `bundled` < `user` < `workspace` < `agent`. A valid higher-precedence skill shadows lower copies and records the hidden definitions. Invalid skills are listed with structured errors and never loaded; if a higher layer is invalid, a valid lower-precedence skill of the same name stays active. The registry can watch existing roots with `fs.watch`, debounce reloads, and tear watchers down on close. Runtime tools `skill_list`, `skill_load`, and `skill_resource_read` load skills on demand. An active skill's `allowed-tools` list can only narrow the tools available to the model; policy, verification, HITL, and Regulatory Mode still apply. `vanta skills validate [path]` checks frontmatter, folder-name match, size caps, relative Markdown links, and secret patterns. Signed skill/plugin indexes use Node `crypto` Ed25519 (`IndexTrustStore`, `signIndex`, `verifySignedIndex`) and fail closed on unknown keys, revoked keys, invalid signatures, stripped signatures, prototype keys, and SHA-256 artifact mismatches. `skills.requireSignedIndex` defaults to `true`, so `skills.import` requires a verified index entry whose digest matches the collected skill files. The loader re-verifies `.vanta-provenance.json` SHA-256 digests on load and rejects post-import tampering. Strict risk scanning defaults to on. `importSkillLibrary` copies `SKILL.md` libraries without executing skill code, writes a `.vanta-provenance.json` sidecar, and records the import in `AuditLog`.
- `@vanta-prime/memory` — append-only JSONL transcripts (`workspace/sessions/<id>.jsonl`), `MEMORY.md`, dated notes, and a SQLite FTS5 index with sanitized queries. Session ids are validated as safe slugs, secrets are redacted before persistence, and later turns reload a bounded history window. Durable note writes are gated by `memory.autoPersist`. Optional hybrid retrieval fuses FTS/BM25 ranks with vector cosine scores (Reciprocal Rank Fusion). `sqlite-vec` is loaded when the native extension is present; otherwise a deterministic JS cosine fallback is used.
- `@vanta-prime/media` — content-addressed artifact store under `<workspace>/.vanta/artifacts/` with a mandatory `<artifactId>.provenance.json` sidecar bound into the hash-chained audit log (`ARTIFACT_CREATED`). `verifyArtifact` re-hashes the artifact and sidecar and fails closed on missing files, tampering, or an unbound audit entry. Media generation is gated by `media.generate`, declared outbound hosts, Integrity Lockdown, and Phase 1 `Verifier` post-checks.
- `@vanta-prime/backends` — `LocalBackend` (confined cwd, stripped env, 30s default timeout), `DockerBackend` (ephemeral container, bind-mounted workspace, `--network=none` default, read-only rootfs, all capabilities dropped, 512MB / 1 vCPU caps; hardened defender mode adds a read-only workspace, non-root user, PID limit, and `no-new-privileges`), `SshBackend` (quoted remote commands, base64 file writes, confined remote paths), `SubagentManager` (isolated `subagents/<run-id>/` workspaces, spawn and backend capability gates, capability intersection at spawn, defender read-only role, and a kill switch that drops capabilities and verifies teardown), and `ProviderRegistry` (typed `chat` / `vision` / `embeddings` / `media` roles, ordered fallback chains, declared outbound hosts, secret references, and multimodal image validation).
- `@vanta-prime/channels` — external channel adapters (`webhook`, Slack-compatible, Discord-compatible) behind a `ChannelManager`. Outbound sends require `channels.externalSend`, an explicit per-channel `recipientAllowlist`, declared outbound hosts, optional HMAC-SHA256 signatures via `secretRef`, and `ApprovalBroker` approval when posture is `ask`. Inbound messages are signature-checked, stamped `origin: "channel:<id>"`, and confined to that channel's `allowedCapabilities` (default empty). A globally allowed operator capability never widens a channel grant.
- `@vanta-prime/agents` — durable multi-agent profiles (`<workspace>/agents.db`) with isolated per-agent workspaces under `<workspace>/agents/<id>/`, explicit skill allowlists, deny-by-default capability grants intersected with global policy, deterministic routing rules, fail-closed cross-agent isolation (`AGENT_CAPABILITY_DENIED`, `AGENT_WORKSPACE_VIOLATION`, `AGENT_SKILL_DENIED`), and a durable agent-to-agent message bus. Live `agent.prompt`, cron, channel, and relayed turns resolve an `AgentProfile` into a required `AgentContext` and enforce those isolation checks inside the runtime tool hook. Inbound channel messages and relayed agent messages automatically start those routed turns. The gateway binds sender identity with `sendAs(authenticatedAgentId, ...)` and stamps every envelope `origin: "agent:<fromAgentId>"`. Relayed capability checks never inherit the sender's grants, never escalate beyond the target grant ∩ global policy ∩ `allowedRelayCapabilities`, and never auto-approve `ask` capabilities (`AGENT_RELAY_CAPABILITY_DENIED`). Gateway RPCs `agents.*` / `agents.messages.*` and `vanta agents` expose profile CRUD, routing, send, list, get, and ack.
- `@vanta-prime/observability` — durable SQLite run timeline spans and a token/cost ledger (`<workspace>/observability.db`). Span attributes are sanitized before persistence. Gateway RPCs `observability.*` and `vanta observe timeline|costs` expose the same store.
- `@vanta-prime/scheduler` — persistent cron jobs (`cron_jobs` table, croner timers) executed inside the gateway process. Job creation is gated by `scheduler.cronWrite`. External delivery goes through `@vanta-prime/channels` (`channels.externalSend`, recipient allowlists, and the channel's declared outbound host). Each job has a missed-run policy (`skip`, `run_once`, or bounded `catch_up`), durable `scheduler_runs` / `scheduler_receipts` rows, and hash-chained `SCHEDULER_MISSED_RUN`, `SCHEDULER_RUN_COMPLETE`, `SCHEDULER_DELIVERY_RECEIPT`, and `SCHEDULER_LOCKDOWN_BLOCKED` audit events. Regulatory Mode jobs must pass citation verification before any channel delivery; a failed check is `REGULATORY_CITATION_FAILED` and sends nothing. `vanta scheduler history|receipts|missed` reads the same gateway RPCs.
- `@vanta-prime/acp-server` — Agent Client Protocol v1 over newline-delimited JSON-RPC 2.0 on `stdio` (`initialize`, `session/new`, `session/load`, `session/prompt`, `session/cancel`, streaming `session/update`, and `session/request_permission`). Prompts run through the gateway so `PolicyEngine`, `ApprovalBroker`, `Verifier`, and `AuditLog` stay authoritative. Incremental text, tool-call, and verification updates stream while a turn runs. IDE permission decisions resolve the exact pending `ApprovalBroker` request and never widen capability. `session/cancel` aborts the active turn, denies pending approvals, and records cancellation. `session/load` restores a persisted session and replays its transcript. stdout carries protocol messages only; diagnostics go to stderr.
- `@vanta-prime/plugins` — plugin manifest (`vanta-plugin.json`) validation, SHA-256 integrity checks, permission request/grant intersection, and a durable install → disabled → enable → disable → remove lifecycle. Plugins never auto-activate on install; `in-process` runtime is limited to bundled first-party plugins. Non-bundled plugins run in an isolated Node child process over newline-delimited JSON-RPC 2.0 with a stripped environment, granted-secret injection, heap limits, timeouts, and fail-closed auto-disable. Active plugins can contribute tools, tighten-only policy hooks, providers, channel contracts, scheduler triggers, and sandboxed UI panels. Plugin tools without `verify` declarations are ask-only. Gateway RPCs `plugins.*` and `vanta plugins` expose list, inspect, validate, install, enable, disable, remove, health, extensions, providers, and UI panels.
- `@vanta-prime/plugin-sdk` — author-facing TypeScript SDK: `definePlugin`, typed contribution builders, `createPluginManifest` with a deterministic `integrity.sha256` helper, and `@vanta-prime/plugin-sdk/testing` with a real PolicyEngine / Verifier / AuditLog harness plus verifier fixtures.
- `create-vanta-plugin` — scaffolds a self-contained plugin (`vanta plugins init <dir>`) with a valid manifest, ready-to-run `dist/main.js`, sample verified tool, optional tighten-only hook and sandboxed UI panel, and a harness-based test file.
- `@vanta-prime/persistent` — durable run records, budget profiles, progress fingerprints, a side-effect ledger keyed on proposal argument hashes, an atomic on-disk store under `<workspace>/persistent/`, bounded interruptible waits, a read-only specialist team with slot-aware concurrency, append-only transcript compaction checkpoints, a durable task ledger with plan/steps and evidence links, per-round workspace checkpoints via `SnapshotStore`, and generalized subagent records under `<workspace>/subagents/` with narrowing-only capability subsets, bounded budgets, and boot recovery that marks interrupted children killed.
- `@vanta-prime/workflows` — declarative `*.vanta.yaml` workflows (`vanta.workflows/v1`) with typed inputs, deny-by-default capabilities, bounded `local`/`frontier` budgets, deterministic step interpolation, JSON-Schema output checks, and a `WorkflowRunner` that persists content-addressed receipts. Pre-execution validation rejects invalid YAML, unknown fields, cyclic or unresolved step references, invalid JSON Schemas, missing inputs, undeclared capabilities, and budget violations before any step runs. Step and workflow outputs pass only after Phase 1 `Verifier` gates (`VERIFY_PASS` / `VERIFY_FAIL`). Integrity lockdown blocks new runs. Optional `worktree: true` executes the run inside an isolated git worktree and tears that worktree down afterwards. Lifecycle events (`WORKFLOW_RUN_START`, `WORKFLOW_STEP_DONE`, `WORKFLOW_GATE_PASS`/`FAIL`, `WORKFLOW_RUN_COMPLETE`/`FAIL`) append to the hash-chained audit log. Gateway RPCs `workflows.discover|validate|run|status|listRuns|cancel` and `vanta workflow list|validate|run|runs|status` expose the same path.
- `@vanta-prime/vcs` — git worktree-per-run isolation under `.vanta/worktrees/<runId>` on branch `vanta/run-<runId>`. Local operations require `vcs.local`. Remote push requires `vcs.remotePush`, a diff-first preview, and explicit `ApprovalBroker` approval bound to `argsSha256`. Integrity lockdown blocks mutating VCS operations and pushes. Lifecycle events (`VCS_WORKTREE_CREATED`, `VCS_COMMIT`, `VCS_PUSH_BLOCKED`, `VCS_PUSH_APPROVED`, `VCS_PUSH_DONE`, `VCS_WORKTREE_REMOVED`) append to the hash-chained audit log. Gateway RPCs `vcs.worktree.create|list|diff|commit|remove` and `vcs.remotePush`, plus `vanta vcs worktrees list|diff|remove` and `vanta vcs push`, expose the same path.
- `@vanta-prime/ui` — React/Vite/Tailwind Operator Console with five hash-routed areas: **Chat** (sessions, transcript search, live streaming), **Activity** (an approvals inbox with diffs and live expiry, audit trail with chain verification, improvements, observability, snapshots), **Automate** (schedules and history, workflows and worktrees, persistent runs, subagents), **Library** (sources, skills and signed indexes, plugins, agents) and **Settings** (posture presets, Off / Ask me / Allow permissions and a policy tester, providers and media, channels, connection). A connection screen checks the gateway address and token before the console opens, and the console reconnects by itself if the gateway restarts. A first-run setup wizard covers provider, posture and an optional first source, works by keyboard, can be skipped and resumed, and ends with a suggested first task. The gateway serves the built console on its own address, and `vanta console` opens it signed in.

Phase 4 adds Persistent Mode: a human-started run continues across rounds until its completion contract is met, paused, or stopped. The model can call `persistent_wait` for a bounded interruptible pause, consult read-only specialists, and spawn general subagents with capability subsets and a kill switch. `persistent_plan_update` keeps a durable task ledger of plan, steps, and evidence links. Before each round the gateway captures a `SnapshotStore` workspace checkpoint so an operator can roll back to the pre-round state with `persistent.rollback`.

## Phase 4.5 — Recursive Agent Improvement (RAI)

Phase 4.5 lets an operator improve skills and other allowlisted artifacts from verified failures without giving the model a path around policy, verification, or human approval.

| Slice | What landed |
| --- | --- |
| R.1 | Failure sorting and artifact post-checks. |
| R.2 | Scrubbed, hash-bound evidence bundles (`evidenceSha256`) persisted as untrusted data. |
| R.3 | Content-addressed, suggest-only lessons library bound to verified evidence hashes. |
| R.4 | Sandboxed `ProbeRunner` that copies a secret-stripped workspace and never writes candidate patches to the live tree. |
| R.5 | Scoped candidates limited to skill files, skill resources, memory notes, non-security prompt text, or additive tighten-only verify checks. |
| R.6 | Deterministic promotion, shadow/canary mode, and `SnapshotStore` auto-rollback. |
| R.7 | Operator Console Improve panel, cohesive `vanta improve` CLI views, Demo D5, and Phase 4.5 exit tests. |

Hard safety invariants:

- Evidence and lessons are untrusted advisory data. Thin or tampered evidence is rejected.
- Probes run against an isolated workspace copy. Live files, policy, capabilities, verifier, snapshots, and lockdown state stay untouched.
- Candidates cannot target protected control paths.
- Promotion requires a passed zero-regression probe, a `VERIFY_PASS` self-modify gate, and explicit human/operator approval. An optional model judge can veto and can never approve.
- Approved changes enter shadow/canary mode first. A regression or post-check failure auto-rolls back through `SnapshotStore`.
- Integrity lockdown blocks probe and promotion writes. The hash-chained audit log records the lifecycle and `verifyChain()` must pass.

Operator Console: open **Activity → Improvements** to follow each proposal through Evidence → Lesson → Candidate → Probe → Your approval → Shadow → Active. Each proposal leads with the problem and the exact diff, and offers one next step; when a step is unavailable, the page shows the gate reasons. Approve, Reject, Activate, and Roll back ask for confirmation and name the item. Evidence and lessons are labeled untrusted. During an integrity lockdown, the banner opens a recovery guide that lists what failed, what is blocked, and only the recovery steps the gateway accepts.

CLI:

```bash
vanta evidence list
vanta improve evidence list
vanta improve evidence show <evidenceId>
vanta improve lessons list
vanta improve lessons show <lessonId>
vanta improve candidates list
vanta improve candidates show <candidateId>
vanta improve candidates approve <candidateId>
vanta improve candidates reject <candidateId>
vanta improve promotions list
vanta improve promotions show <promotionId>
vanta improve promotions rollback <promotionId>
vanta improve demo
vanta demo d5
```

Demo D5 proves the Phase 4.5 exit path: recurring failure → hash-bound evidence and a suggest-only lesson (thin evidence rejected) → isolated skill probe → human-gated shadow promotion → injected regression → snapshot rollback with a verified audit chain.

```bash
pnpm build
bash demos/d5-recursive-improvement/run.sh
vanta improve demo
```

## Phase 5 — Declarative workflows, worktrees, and ACP for IDEs

Phase 5 adds typed `*.vanta.yaml` workflows, isolated git worktrees with diff-first remote push, and a complete ACP surface for editor/IDE clients. Slice 5.4 exposes those controls in the Operator Console and records the Phase 5 exit tests.

| Slice | What landed |
| --- | --- |
| 5.1 | Declarative `*.vanta.yaml` workflows with pre-execution validation, bounded budgets, `Verifier` gates, and deterministic receipts. |
| 5.2 | Git worktree-per-run isolation, `vcs.local` operations, and `vcs.remotePush` gated by capability plus diff-first approval. |
| 5.3 | Complete ACP streaming, `session/request_permission` bridged to `ApprovalBroker`, `session/cancel`, and `session/load`. |
| 5.4 | Operator Console **Workflows & VCS** panel, Phase 5 exit tests, and this documentation. |

Hard safety invariants:

- Workflows are validated before any step runs. Identical inputs produce identical validated outputs and receipt hashes.
- Step and workflow outputs pass only after `Verifier` gates (`VERIFY_PASS` / `VERIFY_FAIL`).
- Worktrees live under `.vanta/worktrees/<runId>` on branch `vanta/run-<runId>` and do not mutate the primary checkout.
- `vcs.remotePush` always requires the capability **and** explicit human approval bound to the current diff. A changed preview after approval is rejected.
- Integrity lockdown blocks new workflow runs, mutating VCS operations, and remote push.
- ACP permission decisions resolve the exact pending `ApprovalBroker` request and never widen capability.

Operator Console: open **Workflows & VCS** to list discovered `*.vanta.yaml` files, inspect validation status, declared capabilities, and budget profile, run or cancel a workflow, and review run history with `inputSha256` / `outputSha256` receipt hashes and gate status. The worktree view lists active run worktrees (branch, run ID, status), shows a unified diff preview, and can remove a worktree or request a diff-first remote push. The panel states that `vcs.remotePush` requires both capability and approval, and that Integrity Lockdown blocks the push.

CLI:

```bash
vanta workflow list
vanta workflow validate echo.vanta.yaml --input message=hello
vanta workflow run echo.vanta.yaml --input message=hello
vanta workflow runs
vanta workflow status <runId>
vanta vcs worktrees list
vanta vcs worktrees diff <runId>
vanta vcs worktrees remove <runId>
vanta vcs push <runId> origin
```

ACP stdio server for an editor/IDE:

```bash
VANTA_WORKSPACE=./workspace node packages/acp-server/dist/main.js
```

Phase 5 exit tests cover identical workflow reruns, IDE approve/cancel/load over ACP, and remote push blocked unless capability and matching diff-first approval are both present.

## Phase 6 — Multi-provider generative media and external channels

Phase 6 adds a typed provider registry, content-addressed media artifacts, external channels with origin capability isolation, and scheduled delivery with missed-run catch-up, durable history, and audit-bound receipts. Slice 6.5 exposes those controls in the Operator Console and records the Phase 6 exit tests.

| Slice | What landed |
| --- | --- |
| 6.1 | Multi-provider registry (`chat`, `vision`, `embeddings`, `media`), bounded failover, declared-host checks, secret refs, and image input. |
| 6.2 | Content-addressed artifact store with provenance sidecars, `media.generate`, bundled media plugin, and optional hybrid memory retrieval. |
| 6.3 | External channel adapters (`webhook`, Slack-compatible, Discord-compatible), per-recipient allowlists, and inbound `channel:<id>` capability isolation. |
| 6.4 | Missed-run policies (`skip`, `run_once`, bounded `catch_up`), durable run history, delivery receipts bound into `AuditLog`, and Regulatory Mode citation checks before channel delivery. |
| 6.5 | Operator Console panels for providers and media artifacts, external channels, and scheduler history and receipts, plus Phase 6 exit tests. |

Hard safety invariants:

- Every registered provider declares `id`, `kind`, `roles`, `baseUrl`, `declaredHosts`, and `secretRef`. Plaintext secrets never appear in config, logs, or audit receipts.
- Fallback happens only on transient or unavailable errors (timeout, 5xx, connection refused, rate limit). Policy denial, Integrity Lockdown, and undeclared outbound hosts stop the chain.
- Image inputs are workspace-confined files or bounded base64 data URIs with a MIME/size allowlist. Audit records store `imageSha256`, `mimeType`, and byte size only.
- Messages with image parts route through the `vision` role, or fail with a typed error when no vision-capable provider is configured.
- Phase 2 `settings.json` provider entries remain valid: omitted roles default to `chat`, omitted `declaredHosts` are derived from `baseUrl`, and `apiKeyRef` remains accepted as an alias of `secretRef`.
- `media.generate` is deny-by-default and blocked under Integrity Lockdown. Generated artifacts are written with provenance sidecars and `ARTIFACT_CREATED` audit entries. Tampering with artifact bytes or the sidecar fails `artifacts.verify`.
- Hybrid `memory.search` (`mode: "hybrid"`) combines keyword and vector ranks. Missing `sqlite-vec` never fails the process.
- `channels.externalSend` stays deny-by-default (high risk, `ask` when enabled) and is blocked under Integrity Lockdown. Every channel config requires an explicit `recipientAllowlist`; unknown recipients are rejected before any HTTP call (`CHANNEL_RECIPIENT_DENIED`).
- Inbound adapter traffic is stamped `origin: "channel:<id>"`. `PolicyEngine.evaluate` intersects required capabilities with that channel's `allowedCapabilities` (default empty). A capability set to `allow` for local operator sessions still cannot run for a channel that was not granted it (`CHANNEL_CAPABILITY_DENIED`).
- Each scheduled job records a missed-run policy. `skip` drops missed slots, `run_once` executes one, and `catch_up` replays a bounded number of slots. Runs and delivery receipts are durable and bound into `AuditLog`.
- Regulatory Mode jobs must pass citation verification before any external send. An uncited report fails closed (`REGULATORY_CITATION_FAILED`) and is not delivered.

Operator Console: open **Providers & Media** to list providers by role, ordered fallback chains, declared hosts, and health, and to inspect content-addressed artifacts with their SHA-256 digest, media type, size, provenance sidecar, and linked audit entry. Open **External Channels** to list webhook, Slack-compatible, and Discord-compatible channels, declared outbound hosts, each `recipientAllowlist`, and inbound `origin: channel:<id>` grants. The panel states that inbound messages cannot exceed the intersection of global policy and per-channel origin grants, and it surfaces pending channel send approvals. Open **Scheduler History** to list jobs with their missed-run policy, durable run history, Regulatory Mode citation-verification status, and delivery receipts bound into `AuditLog`.

CLI:

```bash
vanta providers list
vanta providers roles
vanta providers test [id]
vanta artifacts list
vanta artifacts verify [id]
vanta channels list
vanta channels send <channelId> <recipient> <text>
vanta channels receipts
vanta scheduler history
vanta scheduler receipts
vanta scheduler missed
```

Phase 6 exit tests cover regulatory scheduled webhook delivery with a verified audit chain, content-addressed artifact provenance and round-trip integrity, inbound channel origin capability isolation, and provider fallback with multimodal image scrubbing to `imageSha256`.

## Phase 7 — Multi-agent profiles, routing, isolation, messaging, signed skill indexes, and observability

Phase 7 starts with durable agent profiles, deterministic routing, fail-closed isolation, a gateway-mediated agent-to-agent message bus, optional signed skill/plugin indexes, and a durable observability store for run timelines and token/cost accounting. Slice 7.4 exposes those controls in the Operator Console. Slice 7.5 freezes the 1.0 contracts, records Phase 7 exit tests, and publishes the internal security review.

| Slice | What landed |
| --- | --- |
| 7.1 | Typed `AgentProfile` records, SQLite `AgentProfileStore`, deterministic `RoutingRule` resolution, and strict cross-agent capability, skill, and workspace isolation. |
| 7.2 | Durable `AgentMessageStore` envelopes, immutable gateway origin stamping, deny-by-default messaging allowlists, hop-depth and cycle guards, and strict relayed capability intersection. |
| 7.3 | Optional Ed25519-signed skill/plugin indexes with a persisted trust store, plus `SKILL.md` library importers with provenance sidecars. |
| 7.4 | SQLite observability store for run timeline spans and token/cost rollups, gateway `observability.*` RPCs, `vanta observe` CLI views, and Operator Console panels for multi-agent routing, signed indexes, and observability. |
| 7.5 | 1.0 API freeze (`RPC_API_VERSION`, plugin SDK `1.0.0`, skill schema `1.0`), compatibility tests, Phase 7 exit tests, internal security review, and this documentation. |

Hard safety invariants:

- Each profile has a safe slug id, identity metadata, an optional model override, an explicit skill allowlist, a deny-by-default capability grant, an isolated `workspaceRoot`, and an `enabled` flag.
- Effective capability for an agent is the intersection of global policy, the agent grant, and any channel origin grant. An agent can never escalate beyond global policy or acquire another agent's grants (`AGENT_CAPABILITY_DENIED`).
- Workspace paths are canonicalized with realpath and symlink walking. `..` segments and symlink escapes into another agent's workspace fail closed (`AGENT_WORKSPACE_VIOLATION`).
- Loading a skill that is not on the profile allowlist fails closed (`AGENT_SKILL_DENIED`).
- Routing is deterministic: lower `priority` wins, ties break by rule `id`. Missing, disabled, or unmatched targets fail closed (`AGENT_NOT_FOUND`, `AGENT_DISABLED`, `NO_MATCHING_ROUTE`).
- Agent-to-agent sends are deny-by-default unless both `allowSendTo` and `allowReceiveFrom` permit the pair (`AGENT_MESSAGING_DENIED`). The bus always stamps `origin: "agent:<fromAgentId>"` and rejects caller-supplied origin values (`AGENT_ORIGIN_SPOOF_DENIED`).
- Relays that exceed `maxHopDepth` (default 3) or revisit an agent already on the hop path fail closed (`AGENT_HOP_LIMIT_EXCEEDED`, `AGENT_MESSAGE_LOOP_DENIED`).
- A relayed origin can never inherit the sender's grants, never escalate beyond the target grant ∩ global policy ∩ `allowedRelayCapabilities`, and never auto-approve `ask` capabilities (`AGENT_RELAY_CAPABILITY_DENIED`).
- Every profile mutation, routing decision, isolation denial, send, delivery, and messaging denial appends a hash-chained `AuditLog` entry.
- Signed index verification fails closed (`INDEX_UNTRUSTED_KEY`, `INDEX_KEY_REVOKED`, `INDEX_SIGNATURE_INVALID`, `INDEX_DIGEST_MISMATCH`). Skill library import rejects path traversal and symlink escapes, writes provenance sidecars, and fails closed on collisions unless overwrite is explicit.
- Observability spans store sanitized JSON attributes only. Secrets, credential-like keys, raw binary, and image bytes are redacted or omitted before persistence.

Operator Console: open **Multi-Agent Routing & Messaging** to inspect registered profiles, deterministic routing rules, and recent gateway-stamped agent-to-agent messages. Open **Signed Index & Skill Importers** to review trusted Ed25519 keys, the last signed-index verification result, and imported `SKILL.md` skills with provenance digests. Open **Observability** to follow each run as nested steps with timing and errors, and to review token/cost totals by agent and model. A cost that was never recorded shows as "unknown", not zero.

CLI:

```bash
vanta agents list
vanta agents show <id>
vanta agents create <id>
vanta agents delete <id>
vanta agents routes
vanta agents resolve --origin operator --topic status
vanta agents send <fromAgentId> <toAgentId> <text>
vanta agents messages list [agentId]
vanta agents messages get <id>
vanta agents messages ack <id>
vanta index keygen --key-id ops-1
vanta index keys
vanta index sign payload.json --key-id ops-1
vanta index verify envelope.json --require-signed
vanta skills import ./skill-library --dry-run --strict
vanta observe timeline --run <id> --agent <id>
vanta observe costs --agent <id> --since 2026-12-22T00:00:00.000Z
```

Phase 7 exit tests cover live cross-agent grant and workspace isolation, agent-to-agent relay non-escalation, signed-index tamper rejection with `SKILL.md` import provenance, and observability parent/child spans with secret scrubbing.

The frozen 1.0 contracts are documented in [docs/api-stability-1.0.md](docs/api-stability-1.0.md). The internal pre-release security review is in [docs/security-review-1.0.md](docs/security-review-1.0.md).

## Quickstart

Requires Node.js 22+ and pnpm 9+.

From a fresh machine with this repository checked out, three commands take you from install to a working chat:

```bash
./install.sh
vanta init
vanta console
```

`vanta console` starts the gateway on `127.0.0.1:18789` if it is not running yet and opens the Operator Console in your browser, already signed in. The gateway serves the console itself, so there is no second server and no token to paste. A short setup wizard then connects a model, sets what the agent may do, and ends with a first task.

- `vanta console --no-open` prints the console address and the path of the token file instead of opening a browser. Use it over SSH or in scripts, with `--json` for machine-readable output. The token itself is never printed.
- `vanta console --port <n>` uses another port, for example when a different program already uses 18789. Later `vanta console` and `vanta doctor` runs find a gateway started on a custom port by themselves.
- The browser receives the token in the URL fragment, which is never sent over the network. The console stores it for that tab only and removes it from the address bar at once. The operating system may briefly show the launch command to other users of the same computer; on a shared machine, prefer `--no-open` and paste the token.
- To sign in by hand, open the address and paste the token from `~/.vanta-prime/gateway.token` (or `$VANTA_HOME/gateway.token`).

`vanta doctor` checks Node.js and pnpm, token and secret-file permissions, whether the gateway answers, its port, whether the console is built and served, model-provider reachability, Docker availability, SQLite integrity, and the audit hash chain. Use `vanta doctor --json` for machine-readable output, or `vanta doctor --offline` to skip the live provider probe. Warnings (for example, Docker not installed or the gateway not running) still exit `0`; any failed check exits `1`. Every problem comes with a command or instruction that fixes it.

Optional follow-up commands:

```bash
# optional user service: ./install.sh --install-systemd
vanta status
vanta audit verify
vanta providers list
vanta providers roles
vanta providers test
vanta rollback --list
vanta skills validate
vanta skills import ./skill-library
vanta index keys
vanta plugins init ./my-plugin --id example.my-plugin
vanta plugins validate ./my-plugin
vanta plugins list
vanta persistent plan <sessionId>
vanta persistent checkpoints <sessionId>
vanta persistent rollback <sessionId> --round 1
vanta improve candidates list
vanta improve demo
vanta workflow list
vanta workflow validate echo.vanta.yaml
vanta workflow run echo.vanta.yaml --input message=hello
vanta workflow runs
vanta vcs worktrees list
vanta vcs push <runId>
vanta scheduler history
vanta scheduler receipts
vanta channels list
vanta agents list
vanta agents resolve --origin operator
vanta agents send alpha beta "handoff"
vanta agents messages list beta
vanta observe timeline
vanta observe costs
```

Skills and plugins follow the same local authoring loop: `vanta skills validate` checks disk skills, and `vanta plugins init|validate|install|enable|health` scaffolds and runs a plugin through the isolated host.

`vanta init` creates `~/.vanta-prime` (or `$VANTA_HOME`) with owner-only permissions and stores the gateway token at `<home>/gateway.token`. Pass `--show-token` only when you need the raw token on stdout.

Model providers live in `<home>/settings.json` under `providers`. Each entry stores an optional `apiKeyRef` or `secretRef` (`env:NAME`, `file:PATH`, or `none`) and never a raw API key. Entries may declare `roles`, `declaredHosts`, and ordered `fallbackChains`. `vanta start` reads that file; `VANTA_LLM_URL` / `VANTA_LLM_BASE_URL`, `VANTA_LLM_MODEL`, and `VANTA_LLM_API_KEY` still override when set. Use `vanta providers list`, `vanta providers roles`, and `vanta providers test [id]` to inspect secret status, role chains, and reachability.

From a development tree without installing the wrapper:

```bash
pnpm install
pnpm -r build
pnpm test
```

Run the optional browser smoke test (builds the UI, starts temporary gateways on ephemeral loopback ports, and drives the console both as served by the gateway and from a static server: launch links, the setup wizard, sandboxed plugin panels, approvals, every console area, sign-out, and connection failure and recovery in headless Chromium):

```bash
pnpm test:ui-smoke
```

Set `VANTA_CHROMIUM` if Chromium is installed at a different path.

### Migrating a legacy audit database

An existing database without its audit anchor enters Integrity Lockdown, even when another component created it with zero audit events. A missing anchor can indicate tampering. Preserve a backup and independently confirm the database's provenance and expected audit count against trusted records. A consistent chain alone cannot prove that no history was removed or rewritten. If in doubt, restore a trusted database and matching sidecars together.

Using an authenticated operator WebSocket connection, call `audit.verify` to inspect the count. For a confirmed legacy database only, send the following JSON-RPC request with the independently verified count (zero in this example).

```json
{"jsonrpc":"2.0","id":1,"method":"audit.migrateAnchor","params":{"expectedCount":0}}
```

The gateway checks row IDs, the SQLite sequence, hash links, entry hashes and any checkpoint before creating the missing anchor. It refuses to overwrite any existing anchor, including damaged ones. ACP and agent tickets cannot migrate. Check `audit.verify` again and confirm the returned count. Lockdown remains active until a fresh gateway startup passes integrity checks.

## Proof Demos

Five repeatable in-repo demos prove self-healing verification, the defender kill switch, provenance lockdown, identical security enforcement across model profiles, and the Phase 4.5 recursive-improvement exit path. They run against the built workspace with a built-in mock provider (no network or API keys). See [demos/README.md](demos/README.md).

```bash
pnpm build
pnpm demos
```

Start the gateway (defaults to `ws://127.0.0.1:18789`, workspace `./workspace`, OpenAI-compatible model endpoint `http://127.0.0.1:11434/v1`):

```bash
VANTA_WORKSPACE=./workspace \
VANTA_LLM_BASE_URL=http://127.0.0.1:11434/v1 \
VANTA_LLM_MODEL=your-model \
pnpm dev:gateway
```

If `VANTA_GATEWAY_TOKEN` is unset, an ephemeral token is generated and written to `<workspace>/.gateway-token` (mode `0600`). CLI and ACP clients authenticate with `Authorization: Bearer <token>`. Legacy `?token=<token>` query authentication is still accepted for those clients and is deprecated. The Operator Console never puts the long-lived token on the WebSocket URL: it exchanges the token at `POST /auth/ticket` for a short-lived single-use ticket and connects with `?ticket=...`.

The gateway serves the built Operator Console on its own address, `http://127.0.0.1:18789/` by default. It looks in `packages/ui/dist`; set `VANTA_UI_DIST_DIR` to serve a build from elsewhere. If the console is not built, that page explains how to build it. Console pages are sent with a restrictive Content-Security-Policy. Plugin panels run in a sandboxed frame with a separate policy that allows their inline scripts and styles but no network access, so a panel must contain everything it needs.

To work on the console itself, start the Vite dev server on port 4111 and enter the gateway token:

```bash
pnpm dev:ui
```

Run the ACP stdio server for an editor/IDE (reads `VANTA_GATEWAY_TOKEN` or `<workspace>/.gateway-token`):

```bash
VANTA_WORKSPACE=./workspace node packages/acp-server/dist/main.js
```

RPC methods: `ping`, `health`, `system.status`, `system.version`, `gateway.apiVersion`, `settings.get`, `settings.setCapability`, `settings.update`, `providers.list`, `providers.roles`, `providers.health`, `providers.test`, `policy.capabilities`, `policy.posturePresets`, `policy.testToolCall`, `regulatory.verify`, `audit.tail`, `audit.query`, `audit.verify`, `audit.migrateAnchor`, `verify.classifyFailure`, `integrity.status`, `integrity.check`, `snapshot.list`, `snapshot.restore`, `agent.prompt`, `chat.send`, `agent.cancel`, `subagent.list`, `subagent.spawn`, `subagent.kill`, `persistent.start`, `persistent.status`, `persistent.list`, `persistent.pause`, `persistent.resume`, `persistent.stop`, `persistent.checkpoints`, `persistent.rollback`, `skills.list`, `skills.get`, `skills.validate`, `skills.save`, `skills.import`, `skills.imported`, `index.keys.list`, `index.keys.add`, `index.keys.revoke`, `index.verify`, `observability.timeline.list`, `observability.timeline.getRun`, `observability.usage.record`, `observability.usage.summary`, `plugins.list`, `plugins.get`, `plugins.install`, `plugins.enable`, `plugins.disable`, `plugins.remove`, `plugins.validate`, `plugins.health`, `plugins.extensions`, `plugins.providers.list`, `plugins.ui.list`, `plugins.ui.get`, `plugins.ui.message`, `sources.list`, `sources.ingest`, `sources.remove`, `memory.search`, `sessions.list`, `sessions.get`, `sessions.search`, `cron.list`, `cron.create`, `cron.delete`, `cron.trigger`, `scheduler.history`, `scheduler.receipts`, `scheduler.missed`, `evidence.list`, `evidence.get`, `evidence.verify`, `improve.lessons.list`, `improve.lessons.get`, `improve.lessons.search`, `improve.lessons.record`, `improve.lessons.archive`, `improve.probe.run`, `improve.probe.list`, `improve.probe.status`, `improve.probe.kill`, `improve.probe.killAll`, `improve.candidates.propose`, `improve.candidates.list`, `improve.candidates.get`, `improve.candidates.probe`, `improve.candidates.retry`, `improve.candidates.reject`, `improve.promotions.list`, `improve.promotions.get`, `improve.promotions.promote`, `improve.promotions.recordOutcome`, `improve.promotions.rollback`, `improve.promotions.noChange`, `workflows.discover`, `workflows.validate`, `workflows.run`, `workflows.status`, `workflows.listRuns`, `workflows.cancel`, `vcs.worktree.create`, `vcs.worktree.list`, `vcs.worktree.diff`, `vcs.worktree.commit`, `vcs.worktree.remove`, `vcs.remotePush`, `artifacts.list`, `artifacts.get`, `artifacts.verify`, `media.generate`, `channels.list`, `channels.get`, `channels.send`, `channels.ingestInbound`, `channels.receipts`, `agents.list`, `agents.get`, `agents.create`, `agents.update`, `agents.delete`, `agents.routes.list`, `agents.routes.set`, `agents.routes.resolve`, `agents.send`, `agents.messages.list`, `agents.messages.get`, `agents.messages.ack`, `agents.capability.evaluate`, `agents.workspace.assert`, `agents.skill.assert`, `agents.relay.evaluate`. The frozen v1 catalog is `FROZEN_RPC_METHODS_V1`. Inbound HTTP hooks are accepted at `POST /channels/<id>/inbound` with HMAC-SHA256 signature verification.

## Security posture

The internal 1.0 pre-release security review is in [docs/security-review-1.0.md](docs/security-review-1.0.md). Security is enforced at runtime, never only by prompting the model. No capability is enabled until an operator explicitly turns it on. Changes persist to `<workspace>/settings.json` and append a redacted `SETTINGS_CHANGED` event to the hash-chained audit log. Caller origin on `agent.prompt` and `policy.testToolCall` is stamped by the gateway (`operator`, `acp`, or `cron`); a client-supplied `agentId` is ignored. WebSocket messages are capped at 2 MiB by default. Browser WebSocket upgrades and `POST /auth/ticket` accept loopback Origins (`localhost`, `127.0.0.1`, `::1`) and any Origins listed in `VANTA_ALLOWED_ORIGINS`; other Origins are rejected with HTTP 403. Non-browser clients that omit `Origin` remain allowed after token or ticket authentication. HITL approvals persist in SQLite; pending rows left by a previous process are marked `expired` with reason `gateway_restarted` and recorded as `APPROVAL_EXPIRED` in the hash-chained audit log. Operator events are broadcast to connected clients as `settingsChanged` notifications.

## Layout

```
packages/
  policy/    @vanta-prime/policy    settings, hooks, audit log, regulatory verifier
  gateway/   @vanta-prime/gateway   loopback WS JSON-RPC control plane
  sources/   @vanta-prime/sources   validated source registry, chunking, FTS5 retrieval
  runtime/   @vanta-prime/runtime   providers, tool loop, Regulatory Mode pipeline
  skills/    @vanta-prime/skills    SKILL.md loader/validator, signed index verification, library import
  memory/    @vanta-prime/memory    JSONL transcripts, MEMORY.md, FTS5 session search
  backends/  @vanta-prime/backends  local/docker/ssh execution + subagent manager + provider registry
  scheduler/ @vanta-prime/scheduler cron jobs, missed-run catch-up, run history, regulatory delivery
  acp-server/@vanta-prime/acp-server stdio ACP v1 server bridged to the gateway
  verify/    @vanta-prime/verify    independent tool-proposal verification gate, snapshots, failure classification, artifact post-checks, hash-bound evidence bundles
  plugins/   @vanta-prime/plugins   plugin manifest, host isolation, and extension points
  plugin-sdk/@vanta-prime/plugin-sdk author-facing plugin SDK and test harness
  create-vanta-plugin  create-vanta-plugin  plugin scaffold (`vanta plugins init`)
  persistent/@vanta-prime/persistent durable persistent-run records, task ledger, and subagent state
  improve/   @vanta-prime/improve  lessons library, sandboxed probes, scoped candidates, and promotion
  workflows/ @vanta-prime/workflows declarative *.vanta.yaml workflows, validator, and deterministic runner
  media/     @vanta-prime/media    content-addressed artifacts, provenance sidecars, and media.generate
  channels/  @vanta-prime/channels webhook, Slack-compatible, and Discord-compatible adapters
  agents/    @vanta-prime/agents   multi-agent profiles, routing, isolation, and stamped agent-to-agent messaging
  observability/ @vanta-prime/observability  run timeline spans and token/cost ledger
  vcs/       @vanta-prime/vcs      git worktree-per-run isolation, diff-first previews, and gated remote push
  cli/       @vanta-prime/cli      `vanta` operator CLI, home layout, start/stop/doctor, providers, skills validate/import, signed indexes, plugins, workflows, vcs, channels, agents, observe
  ui/        @vanta-prime/ui       Black & Electric Blue Operator Console
```

## Regulatory Mode

When `regulatory.enabled` is set, `AgentRuntime.runTurn` routes the turn through `RegulatoryPipeline` instead of the tool loop:

1. Retrieval is restricted to the Validated Source Registry (no web, no memory notes). Zero matches returns a deterministic abstention without calling the model.
2. Retrieved passages are labeled `[SRC-001]`, `[SRC-002]`, ... in a per-turn handle map that records source id, title, version, location, provenance SHA-256 and retrieval timestamp. The model is invoked at `temperature: 0`.
3. A deterministic gate checks handle existence, sentence-level citation coverage and lexical entailment (overlap threshold 0.3 by default; an optional `entailmentVerifier` hook can supply model-based judging). Failures trigger up to two repair prompts; after that the draft is replaced by a `VERIFICATION_FAILED` diagnostic.
4. Verified answers get a `Validated Sources & Citations` table and a structured manifest. Use `exportCitationsManifest(targetPath, manifest)` to write `<targetPath>.citations.json`.

## Vanta Desk Integration

Vanta Prime can pair with a local **Vanta Desk** (`vanta.desk/v1`) loopback gateway daemon to expose read-only desktop observation, capability-scoped sessions, policy-gated actions with HITL Approval Cards, and SHA-256 audit chain verification across both the Operator Console and the agent tool loop.

### Configuration

Set these environment variables on the Vanta Prime gateway process:

```bash
VANTA_DESK_URL=http://127.0.0.1:18790
VANTA_DESK_GATEWAY_TOKEN=<vanta-desk-bearer-token>
```

- `VANTA_DESK_TOKEN` is accepted as a fallback if `VANTA_DESK_GATEWAY_TOKEN` is unset.
- **Loopback-only by default:** `VANTA_DESK_URL` must resolve to `127.0.0.1`, `localhost`, or `::1` unless `VANTA_DESK_ALLOW_REMOTE=1` is explicitly set.
- **Token isolation:** The Vanta Desk bearer token is held strictly by the Vanta Prime backend and is never sent to the browser, API responses, or logs.

### Operator Console & Backend Proxy

When configured, open **Activity → Desk** (`#/activity/desk`) in the Operator Console to view `desk.doctor` readiness, trigger read-only screen captures, manage active sessions, resolve pending Approval Cards, and verify Vanta Desk's SQLite WAL SHA-256 audit chain. All browser requests are authenticated with Vanta Prime's gateway token and proxied under `/api/desk/*`:

- `GET /api/desk/status`
- `GET /api/desk/sessions`, `POST /api/desk/sessions`, `POST /api/desk/sessions/:id/revoke`
- `POST /api/desk/observe`
- `GET /api/desk/approvals`, `POST /api/desk/approvals/:id/decide`
- `GET /api/desk/audit/verify`

Integrity Lockdown blocks every `POST` route with HTTP 423.

### Agent-Loop Tools

When Vanta Desk is configured, Vanta Prime registers the following agent tools (and cleanly omits them when unset):

- `desk_doctor`
- `desk_session_list`, `desk_session_create`, `desk_session_revoke`
- `desk_observe` (returns structured display, window, sensitivity, redaction, and image SHA-256 metadata without dumping unbounded base64 into model context)
- `desk_act` (honors Vanta Desk's approval gate and returns `approval_id` when awaiting human approval)
- `desk_approvals_list`
- `desk_audit_verify`

- `desk_doctor`, `desk_observe`, and `desk_audit_verify` require `desk.observe`. `desk_act` and `desk_approvals_list` require `desk.control`. The session tools accept either capability.
- The gateway derives each session's caller and scopes from the agent's grants and rejects `caller`, `scopes`, and `approval_token` arguments. `desk.observe` grants `desk.screen.observe`. `desk.control` grants `desk.input.pointer`, `desk.input.keyboard`, and `desk.window.manage` in `ask` mode. Vanta Desk actions need an observation from the same session, so control normally requires both capabilities.
- Only an operator can approve or deny Approval Cards.
- An agent can list, use, and revoke only the sessions it created. Sessions last at most one hour.
- Channel-origin turns cannot use any Desk tool.
- `desk_session_create`, `desk_session_revoke`, and `desk_act` are write-class tools and are blocked under Integrity Lockdown.

## Credits

Vanta Prime credits the public [agentskills.io](https://agentskills.io) `SKILL.md` layout, [Agent Client Protocol (ACP) v1](https://agentclientprotocol.com/), the open-source runtime and tooling listed in [CREDITS.md](CREDITS.md), and the original SMF Works documentation images in `docs/assets/`. See also [NOTICE](NOTICE).

## License

MIT — Copyright (c) 2026 SMF Works. See `LICENSE`.
