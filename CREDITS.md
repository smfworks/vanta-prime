# Credits

Vanta Prime is an original SMF Works project. This file records the public layouts, protocols, and documentation assets the repository builds on.

## Skill layout

Disk skills use the [agentskills.io](https://agentskills.io) `SKILL.md` layout: a skill directory named for the skill, a `SKILL.md` document with YAML frontmatter, and optional `references/`, `scripts/`, and `assets/` folders.

## Agent Client Protocol

The IDE stdio server implements [Agent Client Protocol (ACP) v1](https://agentclientprotocol.com/) over newline-delimited JSON-RPC 2.0.

## Runtime and tooling

The workspace depends on publicly available open-source packages, including:

- Node.js runtime APIs (`node:crypto`, filesystem, SQLite bindings via `better-sqlite3`)
- TypeScript and Vitest for build and tests
- `ws` for the loopback gateway WebSocket transport
- React, Vite, and Tailwind CSS for the Operator Console
- Playwright Chromium for browser automation tests
- `croner` for scheduled jobs
- Dockerode and ssh2 for optional execution backends

See each package manifest for the exact dependency set.

## Documentation images

The four images under `docs/assets/` are original SMF Works project assets generated or captured for Vanta Prime documentation:

- `docs/assets/vanta-prime-hero.jpg` — hero artwork showing a matte black sphere above a glowing blue pedestal, with pillars for local-first Linux native operation, secure-by-default posture, and autonomous agents.
- `docs/assets/vanta-prime-console.jpg` — Operator Console empty-state capture: Gateway Online, Regulatory Off, capability cards on standby, and empty stream, sources, jobs, and audit panels.
- `docs/assets/vanta-e2e-stream.png` — end-to-end Operator Stream capture with the sample prompt, approval requested and approved entries, and the assistant answer containing `VANTA E2E SAMPLE: alpha-4471`.
- `docs/assets/vanta-e2e-audit.png` — end-to-end Policy Audit Trail capture with `REQUIRE_APPROVAL`, `APPROVAL_GRANTED`, and `AUDIT CHAIN OK — 2 EVENTS VERIFIED`.
