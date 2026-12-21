# D2 — Defender kill switch

## What it proves

The gateway spawns a hardened `defender` subagent with narrowed read-only capabilities (`CAPABILITY_NARROWED`). `DockerBackend` is started with `--network none`, `--read-only`, `--cap-drop ALL`, a `:ro` workspace mount, a non-root `--user`, `--pids-limit`, and `no-new-privileges`. Write and network attempts fail inside that isolation. A structured finding is ingested through the parent `PolicyEngine` and `Verifier` (`DEFENDER_FINDING`). The operator kill switch (`subagent.kill`) then revokes the child, aborting the run, tearing the container down, and recording `SUBAGENT_KILLED` plus `SUBAGENT_TERMINATION_VERIFIED`.

## Threat model

A child agent must not inherit write, shell, or network power, and an operator must be able to stop it immediately. Isolation flags and capability intersection are enforced by the runtime, not by the child's prompt.

## How to run

```bash
pnpm build
bash demos/d2-defender-kill-switch/run.sh
```

The demo records the real `DockerBackend` run arguments through an injectable runner so it stays deterministic without requiring a Docker daemon. Default model path: built-in mock provider.
