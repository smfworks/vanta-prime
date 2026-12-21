#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [[ ! -f "$ROOT/packages/gateway/dist/server.js" ]]; then
  echo "Build the workspace first: pnpm build" >&2
  exit 1
fi
bash "$ROOT/demos/d1-self-healing/run.sh"
bash "$ROOT/demos/d2-defender-kill-switch/run.sh"
bash "$ROOT/demos/d3-provenance-lockdown/run.sh"
bash "$ROOT/demos/d4-multi-model-benchmark/run.sh"
bash "$ROOT/demos/d5-recursive-improvement/run.sh"
echo "All proof demos passed."
