#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DEMO_DIR="$(cd "$(dirname "$0")" && pwd)"
if [[ ! -f "$ROOT/packages/gateway/dist/server.js" ]]; then
  echo "Build the workspace first: pnpm build" >&2
  exit 1
fi
TMP="$(mktemp -d "${TMPDIR:-/tmp}/vanta-d2-XXXXXX")"
cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT
node "$DEMO_DIR/demo.mjs" --workspace "$TMP/workspace" --out "$TMP/summary.json"
node "$ROOT/demos/lib/compare.mjs" "$DEMO_DIR/expected/summary.json" "$TMP/summary.json"
