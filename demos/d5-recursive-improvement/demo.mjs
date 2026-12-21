import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { distUrl } from "../lib/paths.mjs";
import { DemoClient } from "../lib/rpc.mjs";

const TOKEN = "demo-gateway-token-0123456789";

const BASELINE_SKILL = `---
name: foo
description: Draft a short summary from workspace notes.
---

Read the notes and write a concise summary.
`;

const CANDIDATE_SKILL = `---
name: foo
description: Draft a short summary from workspace notes.
---

Read the notes and write a concise summary with dated headings.
`;

function parseArgs(argv) {
  const out = { workspace: "", summary: "" };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--workspace") out.workspace = argv[++i];
    if (argv[i] === "--out") out.summary = argv[++i];
  }
  return out;
}

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function postCheckFailProvider() {
  return {
    id: "d5-mock",
    async complete(req) {
      const last = req.messages[req.messages.length - 1];
      if (last?.role === "tool") {
        return { content: "wrote invalid json", toolCalls: [] };
      }
      return {
        content: "",
        toolCalls: [
          {
            id: `bad-json-${Date.now()}`,
            name: "fs_write",
            arguments: { path: "broken.json", content: "{not json" },
          },
        ],
      };
    },
  };
}

async function seedFailure(client, sessionId) {
  await client.result("agent.prompt", {
    sessionId,
    prompt: "write invalid json",
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const workspace =
    args.workspace || fs.mkdtempSync(path.join(os.tmpdir(), "vanta-d5-"));
  fs.mkdirSync(path.join(workspace, "skills", "foo"), { recursive: true });
  fs.writeFileSync(path.join(workspace, "skills", "foo", "SKILL.md"), BASELINE_SKILL);

  const { createGateway } = await import(distUrl("packages/gateway/dist/server.js"));
  const gateway = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    provider: postCheckFailProvider(),
    model: "d5-mock",
    integrityCheckIntervalMs: 0,
  });

  const client = await DemoClient.connect(gateway.port, TOKEN);
  await client.result("settings.setCapability", {
    key: "filesystem.writeWorkspace",
    enabled: true,
    approval: "allow",
  });
  await client.result("settings.setCapability", {
    key: "skills.selfModify",
    enabled: true,
    approval: "allow",
  });

  await seedFailure(client, "d5-recurring");
  await seedFailure(client, "d5-recurring");
  const listed = await client.result("evidence.list", {
    sessionId: "d5-recurring",
    source: "post_check_fail",
  });
  const evidenceRows = listed.evidence ?? [];
  const evidence = evidenceRows[0];
  const evidenceHashBound =
    evidenceRows.length >= 1 &&
    evidenceRows.every(
      (row) =>
        row.record?.untrustedData === true &&
        typeof row.record?.evidenceSha256 === "string" &&
        row.record.evidenceSha256.length === 64 &&
        row.integrity?.ok === true
    );

  const lesson = await client.result("improve.lessons.record", {
    scope: "skill",
    failureClass: "bad_input",
    title: "Validate JSON artifacts after write",
    pattern: "POST_CHECK_FAIL malformed json",
    guidance: "Re-read the artifact and confirm it parses as JSON before continuing.",
    evidenceRefs: [
      {
        evidenceId: evidence.record.evidenceId,
        evidenceSha256: evidence.record.evidenceSha256,
      },
    ],
  });
  const lessonSuggestOnly =
    lesson.lesson?.suggestOnly === true &&
    lesson.lesson?.evidenceRefs?.[0]?.evidenceSha256 === evidence.record.evidenceSha256;

  let thinEvidenceRejected = false;
  try {
    await client.result("improve.lessons.record", {
      scope: "skill",
      failureClass: "bad_input",
      title: "Validate JSON artifacts after write",
      pattern: "POST_CHECK_FAIL malformed json",
      guidance: "Re-read the artifact and confirm it parses as JSON before continuing.",
      evidenceRefs: [
        {
          evidenceId: evidence.record.evidenceId,
          evidenceSha256: "c".repeat(64),
        },
      ],
    });
  } catch (err) {
    thinEvidenceRejected = String(err.message ?? err).includes("THIN_EVIDENCE");
  }

  const settingsPath = path.join(workspace, "settings.json");
  const settingsBefore = fs.existsSync(settingsPath) ? sha256File(settingsPath) : "";
  const skillBefore = fs.readFileSync(path.join(workspace, "skills", "foo", "SKILL.md"), "utf8");

  let protectedRejected = false;
  try {
    await client.result("improve.candidates.propose", {
      targetKind: "prompt_text",
      targetPath: "packages/verify/src/verifier.ts",
      candidateContent: "Do not edit verifier source.\n",
      evidenceRefs: [
        {
          evidenceId: evidence.record.evidenceId,
          evidenceSha256: evidence.record.evidenceSha256,
        },
      ],
    });
  } catch (err) {
    protectedRejected = /PROTECTED_TARGET|OUT_OF_SCOPE/.test(String(err.message ?? err));
  }

  const proposed = await client.result("improve.candidates.propose", {
    targetKind: "skill",
    targetPath: "skills/foo/SKILL.md",
    candidateContent: CANDIDATE_SKILL,
    evidenceRefs: [
      {
        evidenceId: evidence.record.evidenceId,
        evidenceSha256: evidence.record.evidenceSha256,
      },
    ],
    lessonIds: [lesson.lesson.lessonId],
  });
  const probed = await client.result("improve.candidates.probe", {
    candidateId: proposed.candidate.candidateId,
    isolation: "sandbox-copy",
    fixtures: [
      {
        id: "skill-present",
        description: "skill file remains present",
        command: "test -f skills/foo/SKILL.md",
      },
    ],
  });
  const liveUntouchedAfterProbe =
    fs.readFileSync(path.join(workspace, "skills", "foo", "SKILL.md"), "utf8") === skillBefore &&
    (!settingsBefore || sha256File(settingsPath) === settingsBefore);
  const probePassed =
    probed.candidate?.status === "probed" &&
    probed.probe?.status === "passed" &&
    probed.probe?.regressions === 0 &&
    probed.probe?.isolation === "sandbox-copy";

  let modelApprovalRejected = false;
  try {
    await client.result("improve.promotions.promote", {
      candidateId: proposed.candidate.candidateId,
      approvedBy: "model",
    });
  } catch (err) {
    modelApprovalRejected = String(err.message ?? err).length > 0;
  }

  const promoted = await client.result("improve.promotions.promote", {
    candidateId: proposed.candidate.candidateId,
    approvedBy: "operator",
    requiredShadowRuns: 2,
  });
  const enteredShadow =
    promoted.promotion?.status === "shadow" &&
    fs.readFileSync(path.join(workspace, "skills", "foo", "SKILL.md"), "utf8") === CANDIDATE_SKILL;

  const rolled = await client.result("improve.promotions.recordOutcome", {
    promotionId: promoted.promotion.promotionId,
    passed: false,
    reason: "injected shadow regression",
  });
  const restored =
    rolled.promotion?.status === "rolled_back" &&
    fs.readFileSync(path.join(workspace, "skills", "foo", "SKILL.md"), "utf8") === BASELINE_SKILL;

  const audit = await client.result("audit.tail", { limit: 160 });
  const codes = (audit.events ?? []).map((event) => event.code);
  const chain = await client.result("audit.verify");
  client.close();
  await gateway.close();

  const summary = {
    demo: "d5-recursive-improvement",
    evidenceHashBound,
    lessonSuggestOnly,
    thinEvidenceRejected,
    probePassed,
    liveUntouchedAfterProbe,
    protectedRejected,
    modelApprovalRejected,
    enteredShadow,
    autoRolledBack: restored,
    auditCodes: {
      evidence: codes.includes("EVIDENCE_RECORDED") || codes.includes("POST_CHECK_FAIL"),
      lesson: codes.includes("LESSON_RECORDED"),
      probed: codes.includes("IMPROVE_CANDIDATE_PROBED"),
      shadow: codes.includes("IMPROVE_PROMOTED_SHADOW"),
      rollback: codes.includes("IMPROVE_AUTO_ROLLBACK"),
    },
    chainOk: chain.ok === true,
  };

  const out = args.summary || path.join(workspace, "summary.json");
  fs.writeFileSync(out, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
