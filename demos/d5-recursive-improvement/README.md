# D5 — Recursive improvement

## What it proves

Phase 4.5 exit criteria for Recursive Agent Improvement (RAI):

1. A recurring task failure produces a scrubbed, hash-bound `evidenceSha256` bundle and a suggest-only lesson. Thin evidence without a verified hash is rejected.
2. A scoped skill candidate is probed in an isolated `ProbeRunner` workspace copy against the trusted baseline. The live workspace stays untouched, and protected-path edits are rejected.
3. Promotion requires deterministic gates (`VERIFY_PASS`, zero fixture regressions, self-modify gate, human approval) and enters shadow/canary mode first. A model identity cannot approve.
4. An injected shadow regression auto-rolls back through `SnapshotStore`, restores the prior skill, and leaves `AuditLog.verifyChain()` intact.

## How to run

```bash
pnpm build
bash demos/d5-recursive-improvement/run.sh
vanta improve demo
vanta demo d5
```

Default: built-in mock provider, no network.
