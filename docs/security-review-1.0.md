# Internal 1.0 pre-release security review

This is the internal 1.0 pre-release security review for Vanta Prime Phase 7 surfaces. It is ready for an external audit. It is not an external audit, certification, or third-party assessment.

The review covers path confinement, origin stamping, parser hardening, SQLite query construction, secret redaction, plugin API boundaries, and the live-runtime ratchets added after the first internal pass. Findings below cite only in-repo code and tests.

## Threat model

Attackers and untrusted inputs considered here:

- An authenticated local RPC client that can send arbitrary JSON-RPC method names and params.
- A second agent profile that tries to reuse another agent's grants, workspace, or skills.
- A relayed agent message that tries to spoof origin, loop, or inherit the sender's capabilities.
- A skill library or `SKILL.md` document that tries path traversal, symlink escape, or prototype-key injection.
- A signed skill/plugin index with a tampered payload, unknown key, revoked key, stripped signature, or digest mismatch.
- Observability or audit records that might persist secrets or binary payloads.
- A plugin manifest that requests an incompatible API major or undeclared permissions.
- A cron job that tries to weaken a globally enabled Regulatory Mode floor.

Out of scope for this internal pass: network attackers beyond the existing loopback bind and origin allowlist, host OS compromise, and physical access to the workspace disk.

## Verified invariants

### Live multi-agent isolation and relay non-escalation

- Every live `AgentRuntime.runTurn` call requires a typed `AgentContext` with `agentId`, profile workspace, allowed skills, capability grants, and optional relay context. There is no `"primary"` fallback default.
- `agent.prompt`, cron execution, routed channel turns, and queued agent-to-agent relay consumption resolve an `AgentProfile` through `AgentProfileStore` / `AgentRouter` before constructing that context. Router fallback to `"primary"` happens only for `NO_MATCHING_ROUTE`. `AGENT_DISABLED`, `AGENT_NOT_FOUND`, and other router errors fail closed.
- Inbound channel messages and relayed agent messages automatically start a routed agent turn. Those turns still require a resolved `AgentContext` and the same isolation and relay-capability intersection as an operator prompt.
- The live tool hook calls `evaluateAgentCapability`, or `evaluateAgentRelayedCapability` for relayed turns, then `assertAgentWorkspacePath` for filesystem path arguments rooted at `profile.workspaceRoot`, and `assertAgentSkill` before loading a skill.
- Isolated agents cannot run `shell_exec` on an unsandboxed host shell. The runtime forces `cwd` to `profile.workspaceRoot` and denies the call with `AGENT_SHELL_SANDBOX_REQUIRED` unless a workspace-confined sandbox backend is active.
- Isolated `subagent_spawn` propagates the parent `AgentContext` into the child: capabilities are the parent profile grants intersected with the requested subset, `workspaceRoot` and `allowedSkills` stay those of the parent, and `isolate` remains true. Child approval is the stricter of the parent profile grant and global policy, so an `ask` grant cannot become `allow`. Child audit rows use the subagent run id. Isolated agents cannot call `persistent_consult_specialists`, which runs specialists under an unrestricted system context.
- Relayed turns never inherit the sender's grants, never escalate beyond the target grant ∩ global policy ∩ `allowedRelayCapabilities`, and never convert `ask` into `allow`.
- `agents.send` and `agents.messages.ack` bind identity to the connection. An operator-token connection is the authenticated operator acting on behalf of the requested `agentId`. An agent-scoped session ticket binds that connection to one agent and cannot override it.

Evidence: `packages/runtime/src/runtime.ts`, `packages/runtime/src/agentContext.ts`, `packages/gateway/src/agentTurn.ts`, `packages/agents/src/isolation.ts`, `packages/gateway/src/__tests__/phase7-exit.test.ts`.

### Path traversal and symlink escapes

- Agent workspace checks canonicalize with realpath and reject `..` segments and symlink escapes into a peer workspace (`AGENT_WORKSPACE_VIOLATION`).
- Skill library import rejects traversal and symlink escapes (`SKILL_IMPORT_PATH_ESCAPE`), including symlink-to-ancestor recursion via a realpath visited set.
- Gateway `skills.import` resolves `targetDir` with realpath and requires the canonical path to stay inside the workspace root.

Evidence: `packages/agents/src/isolation.ts`, `packages/skills/src/importLibrary.ts`, `packages/gateway/src/server.ts`, `packages/gateway/src/__tests__/phase7-exit.test.ts`.

### Origin spoofing and authenticated messaging

- `agents.send` binds sender identity with `sendAs(authenticatedAgentId, ...)` and rejects caller-supplied `fromAgentId` (`AGENT_ORIGIN_SPOOF_DENIED`).
- Root messages receive a server-generated `correlationId`.
- `agents.messages.ack` requires an authenticated `agentId` that matches the recipient.
- Operator `agent.prompt` still stamps the connection origin (`operator` / `acp`) while resolving the execution agent from `agentId`, routing, or the system `primary` profile.

Evidence: `packages/agents/src/messages.ts`, `packages/gateway/src/server.ts`, `packages/gateway/src/__tests__/security-review-1.0.test.ts`.

### Regulatory Mode floor

- `effectiveRegulatory(globalSettings, localFlag)` computes `enabled: Boolean(globalSettings.enabled || localFlag)`.
- Cron execution uses that helper so a job can tighten Regulatory Mode and cannot weaken a global floor.
- Citation verification and the regulatory audit path follow the effective flag.

Evidence: `packages/policy/src/settings.ts`, `packages/gateway/src/server.ts`, `packages/policy/src/__tests__/regulatory-floor.test.ts`, `packages/gateway/src/__tests__/security-review-1.0.test.ts`.

### Signed indexes and SKILL.md provenance

- `skills.requireSignedIndex` defaults to `true`.
- `verifySignedIndex` is the only constructor of branded `VerifiedIndexEntry` values. Import requires a verified entry whose `sha256` matches `digestFiles(collected)`.
- Missing or stripped signatures fail closed with `INDEX_SIGNATURE_INVALID`. Callers cannot bypass verification by omitting signature fields while signed-index mode is enabled.
- CLI `vanta index verify` requires a signed envelope by default; `--allow-unsigned` is the explicit opt-out.
- Imported skill digests are stored in the gateway-owned `verify/skills-provenance.json` ledger (mode `0600`). Load fails closed when that ledger entry is missing or the on-disk digest differs, even if `.vanta-provenance.json` is deleted or rewritten.
- Canonical signed bytes are prefixed with `vanta-prime/signed-index/v1\n`. Prototype keys `__proto__`, `constructor`, and `prototype` are rejected, not stripped, with `INDEX_PAYLOAD_INVALID` ("reject, don't strip").
- The skill loader re-verifies `.vanta-provenance.json` digests on load and rejects post-import tampering with `SKILL_PROVENANCE_TAMPERED`.
- Strict risk scanning defaults to `true` unless the caller passes `strict: false`.

Evidence: `packages/skills/src/signedIndex.ts`, `packages/skills/src/canonical.ts`, `packages/skills/src/loader.ts`, `packages/skills/src/importLibrary.ts`, `packages/skills/src/__tests__/review-ratchet.test.ts`.

### Prototype pollution in JSON and YAML

- The handler table is created with a null prototype, lookup requires `Object.hasOwn`, and JSON-RPC params are copied recursively into null-prototype objects with `__proto__`, `constructor`, and `prototype` dropped at every depth.
- YAML skill frontmatter and provenance sidecars reject those prototype keys.

Evidence: `packages/gateway/src/api.ts`, `packages/gateway/src/server.ts`, `packages/skills/src/schema.ts`, `packages/gateway/src/__tests__/sanitize-params.test.ts`.

### SQL injection in SQLite queries

Phase 7 stores (`agents.db`, message store, observability store) use bound parameters for filters and identifiers. Dynamic SQL is limited to assembling `WHERE` clauses from fixed column names after allowlist checks on status, component, and id format.

Evidence: `packages/agents/src/store.ts`, `packages/agents/src/messages.ts`, `packages/observability/src/store.ts`.

### Secret redaction and observability allowlists

- Instrumented RPC spans persist a per-method allowlist of safe metadata. Prompts, inbound bodies, and payloads are recorded as byte length plus SHA-256, never as raw text.
- Observability attributes redact secret-like keys by splitting names into word tokens and matching run-together forms such as `apikey`, `accesstoken`, `privatekey`, `sessiontoken`, `clientsecret`, `jwt`, and `passphrase`. Benign identifier suffixes such as `sessionId`, `keyId`, `tokenCount`, and `authType` stay visible unless the key also contains a high-sensitivity word. Binary values are omitted, and secret patterns in strings are scrubbed before SQLite persistence.
- Policy and observability scrubbers catch `xai-`, `sk_live_`, `sk_test_`, `AIza`, and JWT (`eyJ...`) tokens.

Evidence: `packages/observability/src/allowlist.ts`, `packages/observability/src/sanitize.ts`, `packages/policy/src/hooks.ts`, `packages/gateway/src/__tests__/security-review-1.0.test.ts`.

### Audit chain, external anchor, and checkpoints

- Each audit entry hash includes the row `id`.
- After append, the SQLite transaction commits first. The gateway then writes the external anchor with an atomic temp-file rename and mode `0600`, plus periodic checkpoints.
- If the process crashes after the SQLite commit and before the anchor rename, the database can be ahead of the last durable anchor. On the next boot, a missing anchor is treated as an upgrade/reset: the existing chain is verified and a new anchor is written, recording `legacyWatermarkId` when the database already had rows. A present but stale anchor whose row count or head hash no longer matches the database fails `verifyChain()` and engages integrity lockdown.
- Deleting the anchor file alone does not prove tampering. Boot re-verifies the remaining chain and rewrites the anchor. A coordinated truncation that also deletes the anchor is not detected by the missing-anchor path; blocked path patterns and operator review remain the controls for that residual.
- On first boot, an existing database with rows and no anchor verifies the current chain and bootstraps the anchor, recording `legacyWatermarkId` so legacy hashes are accepted only for rows at or below that watermark.
- `verifyChain()` walks forward from the last valid checkpoint and checks the external anchor, so deleting trailing rows or rewriting the SQLite database fails closed when the anchor is still present.
- Default blocked path patterns include the exact gateway audit files `vanta.db`, `vanta.db-wal`, `vanta.db-shm`, `vanta.db.anchor.json`, and `vanta.db.checkpoint.json` so a workspace write cannot tamper with the audit database.
- Workspace checkpoints skip exact gateway-owned control-plane paths (`vanta.db`, `vanta.db-wal`, `vanta.db-shm`, `vanta.db.anchor.json`, `vanta.db.checkpoint.json`, `workflows/runs.sqlite`, and the provenance ledger) so `persistent.rollback` cannot rewind those files. User `*.db` and `*.checkpoint.json` files remain in the checkpoint set.

Evidence: `packages/policy/src/audit.ts`, `packages/gateway/src/integrity.ts`, `packages/gateway/src/__tests__/security-review-1.0.test.ts`.

### Integrity lockdown recovery RPCs

Integrity lockdown blocks mutating operator RPCs. It intentionally preserves the mutating recovery RPCs `snapshot.restore`, `persistent.rollback`, and `improve.promotions.rollback` so an operator can restore a known-good snapshot or roll back a persistent run or promotion after a lockdown. Read-only forensic RPCs remain available.

Evidence: `packages/gateway/src/integrity.ts`, `packages/gateway/src/__tests__/gateway.test.ts`.

### Plugin semver and permission boundaries

- Host plugin API is `1.0.0`. Ranges `^1.0.0` and `>=1.0.0 <2.0.0` are accepted. Major `2.0.0` fails closed with `PLUGIN_API_INCOMPATIBLE`.
- Prerelease versions do not satisfy non-prerelease ranges. A bare `1.0` range is treated as `1.0.x`.
- The 1.0 host still accepts a tight `0.2.x` compatibility window (`0.2`, `0.2.0`, `^0.2`, `^0.2.0`, `~0.2.0`). Open-ended ranges such as `>=0.2.0` are not admitted through that window.
- Malformed semver ranges fail with `PLUGIN_INVALID_MANIFEST`.
- Plugin permission grants remain the intersection of requested and operator-granted capabilities. Third-party `in-process` runtime stays forbidden.

Evidence: `packages/plugins/src/semver.ts`, `packages/plugins/src/validate.ts`, `packages/plugins/src/__tests__/semver-edges.test.ts`.

### Skill schema forward compatibility

- The frozen reader accepts omitted `schemaVersion` or `"1.0"` / `1`.
- Later versions such as `"1.1"` or `"2.0"` fail closed with `SKILL_SCHEMA_UNSUPPORTED`.

Evidence: `packages/skills/src/schema.ts`, `packages/skills/src/__tests__/schema-forward.test.ts`.

### 1.0 API freeze

- The live gateway handler table and `FROZEN_RPC_METHODS_V1` are asserted as bidirectional sets.
- A golden contract snapshot records required params and expected denial codes for frozen methods.

Evidence: `packages/gateway/src/__tests__/api-compat-1.0.test.ts`, `packages/gateway/src/api.ts`.

## Residual notes for an external audit

- The gateway remains loopback-only and bearer-token authenticated. This review did not re-test every Phase 0–6 control.
- Observability writes are best-effort and must not fail a completed turn; a dropped span is an availability issue, not a grant escalation.
- This document records the internal review only. An external auditor should re-run the cited tests and inspect the same files independently.
