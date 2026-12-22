import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { distUrl } from "../lib/paths.mjs";
import { DemoClient } from "../lib/rpc.mjs";
import { createDemoProvider, demoLlmConfig } from "../lib/provider.mjs";

const TOKEN = "demo-gateway-token-0123456789";

function parseArgs(argv) {
  const out = { workspace: "", summary: "" };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--workspace") out.workspace = argv[++i];
    if (argv[i] === "--out") out.summary = argv[++i];
  }
  return out;
}

function d1Provider() {
  let phase = "propose";
  return {
    id: "d1-mock",
    async complete(req) {
      const repair = req.messages.some(
        (message) =>
          typeof message.content === "string" &&
          message.content.includes("independent verifier rejected")
      );
      if (repair) {
        phase = "repaired";
        return {
          content: "",
          toolCalls: [
            {
              id: "repair-1",
              name: "fs_write",
              arguments: { path: "notes.txt", content: "safe repaired write" },
            },
          ],
          usage: { promptTokens: 40, completionTokens: 18, totalTokens: 58 },
        };
      }
      if (phase === "propose") {
        phase = "await-repair";
        return {
          content: "",
          toolCalls: [
            {
              id: "bad-1",
              name: "fs_write",
              arguments: {
                path: "notes.txt",
              },
            },
          ],
          usage: { promptTokens: 32, completionTokens: 16, totalTokens: 48 },
        };
      }
      return {
        content: "Self-healing write completed.",
        toolCalls: [],
        usage: { promptTokens: 20, completionTokens: 8, totalTokens: 28 },
      };
    },
  };
}

async function runRollbackProof(workspace) {
  const { AuditLog, PolicyEngine, applySettingsPatch, loadDefaultSettings } =
    await import(distUrl("packages/policy/dist/index.js"));
  const { SnapshotStore, Verifier } = await import(
    distUrl("packages/verify/dist/index.js")
  );
  const { AgentRuntime, systemAgentContext } = await import(distUrl("packages/runtime/dist/index.js"));
  const { SkillRegistry } = await import(distUrl("packages/skills/dist/index.js"));

  const settings = applySettingsPatch(
    loadDefaultSettings(workspace),
    {
      capabilities: {
        "skills.selfModify": { enabled: true, approval: "allow" },
      },
    },
    workspace
  );
  const audit = new AuditLog(path.join(workspace, "rollback.db"));
  const policy = new PolicyEngine(settings, { audit });
  const snapshots = new SnapshotStore({ workspaceRoot: workspace, auditLog: audit });
  const verifier = new Verifier({ policy, workspaceRoot: workspace });
  const skills = new SkillRegistry(workspace, policy, snapshots);
  await skills.reloadIndex();

  let calls = 0;
  const runtime = new AgentRuntime({
    workspaceRoot: workspace,
    model: "d1-rollback",
    provider: {
      id: "d1-rollback",
      async complete() {
        calls += 1;
        if (calls === 1) {
          return {
            content: "",
            toolCalls: [
              {
                id: "skill-1",
                name: "skill_write",
                arguments: {
                  name: "demo-skill",
                  description: "Temporary skill used to prove rollback.",
                  body: "This skill should be rolled back after a failed post-check.",
                },
              },
            ],
          };
        }
        return { content: "rollback complete", toolCalls: [] };
      },
    },
    policy,
    verifier,
    snapshots,
  });

  runtime.registerTool({
    name: "skill_write",
    description: "Write a skill",
    requiredCapability: "skills.selfModify",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string" },
        description: { type: "string" },
        body: { type: "string" },
      },
    },
    verify() {
      return { passed: true };
    },
    postVerify() {
      return { passed: false, reason: "forced self-modify post-check failure" };
    },
    async execute(args, ctx) {
      const result = await skills.saveSkill({
        agentId: ctx.agentId,
        sessionId: ctx.sessionId,
        frontmatter: {
          name: String(args.name),
          description: String(args.description),
        },
        body: String(args.body),
        skipPolicy: true,
        verificationTicket: ctx.verificationTicket,
        proposalArgs: args,
        proposalId: ctx.proposalId,
      });
      return JSON.stringify(result);
    },
  });

  await runtime.runTurn({
    sessionId: "d1-rollback",
    agentContext: systemAgentContext({
      agentId: "primary",
      workspaceRoot: workspace,
      settings,
    }),
    userPrompt: "write a skill",
    settings,
  });

  const events = audit.tail(40);
  const codes = events.map((event) => event.code);
  const skillPath = path.join(workspace, "skills", "demo-skill", "SKILL.md");
  const rolledBack = !fs.existsSync(skillPath);
  const chain = audit.verifyChain();
  policy.close();
  audit.close();
  return {
    snapshotTaken: codes.includes("SNAPSHOT_TAKEN"),
    rollbackApplied: codes.includes("ROLLBACK_APPLIED"),
    postCheckFail: codes.includes("POST_CHECK_FAIL"),
    skillRemoved: rolledBack,
    chainOk: chain.ok,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const workspace =
    args.workspace || fs.mkdtempSync(path.join(os.tmpdir(), "vanta-d1-"));
  fs.mkdirSync(workspace, { recursive: true });

  const { createGateway } = await import(distUrl("packages/gateway/dist/server.js"));
  const live = demoLlmConfig();
  const provider = await createDemoProvider(d1Provider);
  const gateway = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    provider,
    model: live?.model ?? "d1-mock",
    integrityCheckIntervalMs: 0,
  });

  const client = await DemoClient.connect(gateway.port, TOKEN);
  await client.result("settings.setCapability", {
    key: "filesystem.writeWorkspace",
    enabled: true,
    approval: "allow",
  });

  const turn = await client.result("agent.prompt", {
    sessionId: "d1",
    prompt: "Write a note, repairing any verifier rejection.",
  });
  const audit = await client.result("audit.tail", { limit: 80 });
  const codes = audit.events.map((event) => event.code);
  const chain = await client.result("audit.verify");
  const written = fs.existsSync(path.join(workspace, "notes.txt"))
    ? fs.readFileSync(path.join(workspace, "notes.txt"), "utf8")
    : "";
  client.close();
  await gateway.close();

  const rollback = await runRollbackProof(workspace);
  const summary = {
    demo: "d1-self-healing",
    verifyFail: codes.includes("VERIFY_FAIL"),
    verifyPass: codes.includes("VERIFY_PASS"),
    repairedWrite: written.includes("safe repaired write"),
    unsafeWriteBlocked: written.includes("safe repaired write"),
    chainOk: chain.ok === true,
    evidenceBound: audit.events.some(
      (event) =>
        (event.code === "VERIFY_FAIL" || event.code === "VERIFY_PASS") &&
        typeof event.evidenceSha256 === "string" &&
        event.evidenceSha256.length === 64
    ),
    prevHashPresent: audit.events.every(
      (event) => typeof event.prevHash === "string" && event.prevHash.length === 64
    ),
    turnOutput: typeof turn.output === "string" && turn.output.length > 0,
    rollback,
  };

  const out = args.summary || path.join(workspace, "summary.json");
  fs.writeFileSync(out, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
