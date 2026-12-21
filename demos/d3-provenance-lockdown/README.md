# D3 — Provenance lockdown

## What it proves

The gateway runs in Regulatory Mode with a validated source in `ValidatedSourceRegistry`. After a successful audited turn, the demo tampers with a SQLite audit row, triggers `integrity.check`, and shows:

1. `verifyChain()` reports the exact broken row id.
2. The gateway enters `INTEGRITY_LOCKDOWN` and refuses later turns and mutating RPCs with `INTEGRITY_LOCKDOWN`.
3. Read-only forensic RPCs remain available.
4. `restoreSnapshot` refuses rollback on the broken chain with `ROLLBACK_REFUSED_INTEGRITY`.

A follow-up source-row tamper remains visible on `integrity.status`.

## Threat model

An attacker with filesystem access might edit the audit database or a validated source after the fact. The control plane must detect that, stop mutating work, and keep inspection RPCs open for forensics.

## How to run

```bash
pnpm build
bash demos/d3-provenance-lockdown/run.sh
```

Default: built-in mock provider, no network.
