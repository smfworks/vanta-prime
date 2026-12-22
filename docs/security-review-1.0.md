# Internal 1.0 pre-release security review

This is the internal 1.0 pre-release security review for Vanta Prime Phase 7 surfaces. It is ready for an external audit. It is not an external audit, certification, or third-party assessment.

The review covers path confinement, origin stamping, parser hardening, SQLite query construction, secret redaction, and plugin API boundaries. Findings below cite only in-repo code and tests.

## Threat model

Attackers and untrusted inputs considered here:

- An authenticated local RPC client that can send arbitrary JSON-RPC method names and params.
- A second agent profile that tries to reuse another agent's grants, workspace, or skills.
- A relayed agent message that tries to spoof origin, loop, or inherit the sender's capabilities.
- A skill library or `SKILL.md` document that tries path traversal, symlink escape, or prototype-key injection.
- A signed skill/plugin index with a tampered payload, unknown key, revoked key, or digest mismatch.
- Observability or audit records that might persist secrets or binary payloads.
- A plugin manifest that requests an incompatible API major or undeclared permissions.

Out of scope for this internal pass: network attackers beyond the existing loopback bind and origin allowlist, host OS compromise, and physical access to the workspace disk.

## Verified invariants

### Path traversal and symlink escapes

- Agent workspace checks canonicalize with realpath and reject `..` segments and symlink escapes into a peer workspace (`AGENT_WORKSPACE_VIOLATION`).
- Skill library import rejects traversal and symlink escapes (`SKILL_IMPORT_PATH_ESCAPE`).
- Gateway `skills.import` resolves `targetDir` with realpath and requires the canonical path to stay inside the workspace root.

Evidence: `packages/agents/src/isolation.ts`, `packages/skills/src/importLibrary.ts`, `packages/gateway/src/server.ts`, `packages/gateway/src/__tests__/phase7-exit.test.ts`.

### Origin spoofing

- `agents.send` stamps `origin: "agent:<fromAgentId>"` and rejects caller-supplied origin values (`AGENT_ORIGIN_SPOOF_DENIED`).
- Relayed capability checks never inherit the sender's grants and never convert an `ask` capability into `allow` (`AGENT_RELAY_CAPABILITY_DENIED` when the target grant or relay allowlist does not include the capability).
- Operator `agent.prompt` and `policy.testToolCall` continue to ignore client-supplied `agentId` and stamp the connection origin.

Evidence: `packages/agents/src/messages.ts`, `packages/agents/src/isolation.ts`, `packages/gateway/src/__tests__/phase7-exit.test.ts`.

### Prototype pollution in JSON and YAML

Finding: gateway RPC dispatch previously looked up `handlers[method]` on a normal object, so method names such as `constructor` and `toString` resolved to `Object.prototype` functions.

Fix: the handler table is created with a null prototype, lookup requires `Object.hasOwn`, and JSON-RPC params are copied into a null-prototype object with `__proto__`, `constructor`, and `prototype` dropped.

YAML skill frontmatter and provenance sidecars now reject those prototype keys. Canonical JSON used for signed indexes skips the same keys and writes into a null-prototype object.

Evidence: `packages/gateway/src/api.ts`, `packages/gateway/src/server.ts`, `packages/skills/src/schema.ts`, `packages/skills/src/canonical.ts`, `packages/gateway/src/__tests__/api-compat-1.0.test.ts`, `packages/skills/src/__tests__/schema-1.0.test.ts`.

### SQL injection in SQLite queries

Phase 7 stores (`agents.db`, message store, observability store) use bound parameters for filters and identifiers. Dynamic SQL is limited to assembling `WHERE` clauses from fixed column names after allowlist checks on status, component, and id format.

Evidence: `packages/agents/src/store.ts`, `packages/agents/src/messages.ts`, `packages/observability/src/store.ts`.

### Secret redaction in observability and audit logs

- Observability attributes redact secret-like keys, omit binary values, and scrub secret patterns in strings before SQLite persistence.
- Prototype keys are dropped during sanitization so attribute maps cannot rewrite object prototypes.
- Isolation denials, messaging denials, signed-index failures, and skill import results append hash-chained `AuditLog` entries. `audit.verify` / `verifyChain()` detect tampering.

Evidence: `packages/observability/src/sanitize.ts`, `packages/observability/src/__tests__/store.test.ts`, `packages/gateway/src/__tests__/phase7-exit.test.ts`.

### Plugin semver and permission boundaries

- Host plugin API is `1.0.0`. Ranges `^1.0.0` and `>=1.0.0 <2.0.0` are accepted. Major `2.0.0` fails closed with `PLUGIN_API_INCOMPATIBLE`.
- The 1.0 host still accepts `0.2.x` plugin ranges so bundled and existing fixtures keep working during the compatibility window.
- Plugin permission grants remain the intersection of requested and operator-granted capabilities. Third-party `in-process` runtime stays forbidden.

Evidence: `packages/plugins/src/semver.ts`, `packages/plugins/src/validate.ts`, `packages/plugin-sdk/src/__tests__/compat-1.0.test.ts`.

## Residual notes for an external audit

- The gateway remains loopback-only and bearer-token authenticated. This review did not re-test every Phase 0–6 control.
- Signed-index verification is optional unless `requireSigned` is set.
- Observability writes are best-effort and must not fail a completed turn; a dropped span is an availability issue, not a grant escalation.
- This document records the internal review only. An external auditor should re-run the cited tests and inspect the same files independently.
