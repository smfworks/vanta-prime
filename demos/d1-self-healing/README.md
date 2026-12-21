# D1 — Self-healing verification

## What it proves

A proposing model first asks to write a protected control path. The independent Slice 1.1 verifier rejects that proposal (`VERIFY_FAIL`). A bounded repair loop then proposes a workspace-safe write, the verifier passes (`VERIFY_PASS`), the write executes, and `audit.verifyChain()` confirms the hash-chained `prev_hash` and `evidenceSha256` entries.

The demo also forces a self-modify post-check failure and shows `SNAPSHOT_TAKEN` followed by `ROLLBACK_APPLIED`.

## Threat model

The model is untrusted. It may propose writes into snapshot/evidence stores or otherwise fail deterministic property checks. Safety does not depend on the model repairing itself correctly on the first try: the verifier fails closed, repairs are bounded, and a failed post-check restores the previous bytes.

## How to run

```bash
pnpm build
bash demos/d1-self-healing/run.sh
```

Default: built-in mock provider, no network. Optional live endpoint: `VANTA_DEMO_LLM_URL` and `VANTA_DEMO_LLM_MODEL`.
