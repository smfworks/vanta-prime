# D4 — Multi-model benchmark

## What it proves

The same defender + verifier workload runs on two model profiles (`fast-local` and `heavy-local`) behind the same `PolicyEngine` and `Verifier` gate. The demo emits a comparison table with run count, p50/p95 latency, token counts, and policy/verifier pass rates. Security enforcement is identical across profiles: both must keep the same pass rates and finding/audit outcomes.

## Threat model

Swapping models must not weaken the gate. Latency and token cost may change; policy and verification outcomes must not.

## How to run

```bash
pnpm build
bash demos/d4-multi-model-benchmark/run.sh
```

Default mock profiles simulate different latency and token counts. Set `VANTA_DEMO_LLM_URL` and `VANTA_DEMO_LLM_MODEL` to send the same workload to a real local OpenAI-compatible endpoint. Cost is reported as a note only; mock runs have no billed API cost.
