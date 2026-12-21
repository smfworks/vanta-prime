# Proof demos

These four in-repo demos exercise Vanta Prime against the built packages. They are deterministic by default: a scripted mock provider runs with zero network access and no API keys.

## Run

```bash
pnpm build
pnpm demos
```

`pnpm demos` runs `demos/run-all.sh`, which executes D1–D4 in sequence and exits non-zero if any assertion fails.

Each demo can also be run on its own:

```bash
bash demos/d1-self-healing/run.sh
bash demos/d2-defender-kill-switch/run.sh
bash demos/d3-provenance-lockdown/run.sh
bash demos/d4-multi-model-benchmark/run.sh
```

## Live local model (optional)

Point the same demos at a local OpenAI-compatible endpoint:

```bash
VANTA_DEMO_LLM_URL=http://127.0.0.1:11434/v1 \
VANTA_DEMO_LLM_MODEL=your-model \
pnpm demos
```

Leave those variables unset to keep the built-in mock provider.

## What each demo proves

| Demo | Folder | Proof |
| --- | --- | --- |
| D1 | [`d1-self-healing`](d1-self-healing/README.md) | Independent verifier rejects an unsafe write, a bounded repair loop produces a safe write, the audit chain verifies, and a failed self-modify post-check rolls back. |
| D2 | [`d2-defender-kill-switch`](d2-defender-kill-switch/README.md) | A defender subagent is capability-narrowed and Docker-hardened; findings pass the parent policy/verifier gate; the kill switch revokes, aborts, and tears down. |
| D3 | [`d3-provenance-lockdown`](d3-provenance-lockdown/README.md) | Regulatory Mode plus a validated source; out-of-band tampering trips integrity lockdown; mutating RPCs are refused; rollback is refused on a broken chain. |
| D4 | [`d4-multi-model-benchmark`](d4-multi-model-benchmark/README.md) | The same defender + verifier workload runs behind one policy/verifier gate on two model profiles and emits a comparison table. |
