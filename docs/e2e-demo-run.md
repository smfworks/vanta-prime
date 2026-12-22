# End-to-end run: approval-gated read and audit verification

Date: 2026-12-20
Repository state: `main` at `c53fbaf0f625b55f7c5ef184b1780713ada93317`
Scope: manual proof-of-concept run, not an automated test.

This run exercised the complete operator loop: a real model requested a capability-gated tool, the Operator Console showed the pending approval, the operator approved it, the tool returned workspace content, the model answered with that content, and the policy audit chain verified. No policy, runtime, gateway, or UI source code was changed for the run.

## Setup

- Built all packages with `pnpm -r build`.
- Started the gateway on loopback `127.0.0.1:4110` (the default port at the time; it is now `18789`) against a throwaway workspace containing one file, `notes.txt`:

  ```text
  VANTA E2E SAMPLE: alpha-4471
  Second line for the demo.
  ```

- Connected the gateway to a local OpenAI-compatible model endpoint using `DeepSeek-V4.1-Flash-1214-DERISKED`.
- Started the built Operator Console preview on `127.0.0.1:4111` and opened it in headless Chromium at 1440×900 with a temporary bearer token. The token and workspace path are not recorded here.

## Run

1. Enabled `filesystem.readWorkspace` in the console (1/12 capabilities online) and set its approval mode to `ask`.
2. Submitted this prompt: `Use the fs_read tool to read notes.txt and tell me exactly what it says.`
3. The model requested `fs_read` with `{"path":"notes.txt"}`. The console showed a pending approval, `apr_324c045a7bbcfae6`, and the policy audit recorded:

   ```text
   #1  fs_read  REQUIRE_APPROVAL  builtin.capability-gate  APPROVAL_REQUIRED
   ```

4. Clicked **Approve** in the Operator Console. The audit recorded:

   ```text
   #2  fs_read  ALLOW  approval  APPROVAL_GRANTED
   ```

5. The tool returned the file content, and the model answered:

   ```text
   Here's exactly what `notes.txt` contains:

   VANTA E2E SAMPLE: alpha-4471
   Second line for the demo.

   Two lines total: the first is `VANTA E2E SAMPLE: alpha-4471`, and the second is `Second line for the demo.`
   ```

6. Clicked **Verify chain** in the Policy Audit Trail. The console displayed:

   ```text
   AUDIT CHAIN OK — 2 EVENTS VERIFIED.
   ```

## Screenshots

The Operator Stream shows the prompt, both system approval entries, and the assistant answer.

![Operator Stream with the user prompt, approval requested and approved system entries, and the assistant answer containing VANTA E2E SAMPLE: alpha-4471.](assets/vanta-e2e-stream.png)

The Policy Audit Trail shows the two audit entries and the chain verification result.

![Policy Audit Trail with record #1 REQUIRE_APPROVAL and record #2 ALLOW APPROVAL_GRANTED, plus the message AUDIT CHAIN OK — 2 EVENTS VERIFIED.](assets/vanta-e2e-audit.png)

## What this covers

- A capability starts off and is explicitly enabled by an operator.
- A real model can request `fs_read` without direct filesystem access.
- The policy gate holds the call in `ask` mode until the operator approves it.
- The tool output reaches the model and the operator only after approval.
- The audit log records the policy decision and the approval, and the hash chain verifies.

This run does not exercise Docker, SSH, outbound HTTP, shell execution, scheduler, or Regulatory Mode. It is a manual run record, not a substitute for an automated end-to-end test suite.
