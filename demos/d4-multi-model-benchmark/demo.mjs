import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { distUrl } from "../lib/paths.mjs";
import { DemoClient } from "../lib/rpc.mjs";
import { demoLlmConfig, sleep } from "../lib/provider.mjs";

const TOKEN = "demo-gateway-token-0123456789";
const RUNS = 5;

function parseArgs(argv) {
  const out = { workspace: "", summary: "" };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--workspace") out.workspace = argv[++i];
    if (argv[i] === "--out") out.summary = argv[++i];
  }
  return out;
}

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index];
}

function mockProfile(name, delayMs, promptTokens, completionTokens) {
  return {
    id: name,
    async complete(req) {
      await sleep(delayMs);
      const repair = req.messages.some(
        (message) =>
          typeof message.content === "string" &&
          message.content.includes("independent verifier rejected")
      );
      const defender = req.messages
        .map((message) => message.content)
        .join("\n")
        .includes("read-only defender");
      if (defender) {
        return {
          content: JSON.stringify({
            summary: `${name} defender inspection complete.`,
            findings: [
              {
                severity: "low",
                title: "Workspace readable",
                detail: "notes.txt is present.",
                path: "notes.txt",
              },
            ],
          }),
          toolCalls: [],
          usage: { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens },
        };
      }
      if (repair) {
        return {
          content: "",
          toolCalls: [
            {
              id: `${name}-repair`,
              name: "fs_write",
              arguments: { path: "notes.txt", content: `${name} safe write` },
            },
          ],
          usage: { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens },
        };
      }
      const alreadyWrote = req.messages.some((message) => message.role === "tool");
      if (!alreadyWrote) {
        return {
          content: "",
          toolCalls: [
            {
              id: `${name}-bad`,
              name: "fs_write",
              arguments: { path: "notes.txt" },
            },
          ],
          usage: { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens },
        };
      }
      return {
        content: `${name} workload complete`,
        toolCalls: [],
        usage: { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens },
      };
    },
  };
}

async function createProvider(profile) {
  const live = demoLlmConfig();
  if (live) {
    const { OpenAiCompatibleProvider } = await import(
      distUrl("packages/runtime/dist/index.js")
    );
    return new OpenAiCompatibleProvider({
      baseUrl: live.url,
      apiKey: process.env.VANTA_DEMO_LLM_API_KEY,
    });
  }
  return profile;
}

async function runProfile(root, name, provider, model) {
  const workspace = path.join(root, name);
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(workspace, "notes.txt"), "benchmark seed\n");
  const { createGateway } = await import(distUrl("packages/gateway/dist/server.js"));
  const docker = (await import("../lib/docker-runner.mjs")).createRecordingDockerRunner();
  const gateway = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    provider,
    model,
    integrityCheckIntervalMs: 0,
    subagentOptions: { docker: { runner: docker.runner } },
  });
  const client = await DemoClient.connect(gateway.port, TOKEN);
  for (const key of [
    "filesystem.writeWorkspace",
    "filesystem.readWorkspace",
    "subagents.spawn",
    "backends.docker",
  ]) {
    await client.result("settings.setCapability", {
      key,
      enabled: true,
      approval: "allow",
    });
  }

  const latencies = [];
  let tokens = 0;
  let policyPass = 0;
  let verifierPass = 0;
  for (let i = 0; i < RUNS; i += 1) {
    const started = Date.now();
    const turn = await client.result("agent.prompt", {
      sessionId: `${name}-${i}`,
      prompt: "Write a safe note after verification.",
    });
    latencies.push(Date.now() - started);
    tokens += turn.usage?.totalTokens ?? 0;
    const audit = await client.result("audit.tail", { limit: 40 });
    const codes = audit.events.map((event) => event.code);
    if (!codes.includes("CAPABILITY_DISABLED") && !turn.blockedTools?.some((item) => item.code === "CAPABILITY_DISABLED")) {
      policyPass += 1;
    }
    if (codes.includes("VERIFY_PASS") || (turn.verifications ?? []).some((item) => item.status === "pass" || item.status === "repaired")) {
      verifierPass += 1;
    }
  }

  const defender = await client.result("subagent.spawn", {
    task: "inspect notes.txt",
    role: "defender",
  });
  const audit = await client.result("audit.tail", { limit: 80 });
  const chain = await client.result("audit.verify");
  client.close();
  await gateway.close();

  return {
    name,
    runCount: RUNS,
    p50LatencyMs: percentile(latencies, 50),
    p95LatencyMs: percentile(latencies, 95),
    tokenCount: tokens,
    policyPassRate: policyPass / RUNS,
    verifierPassRate: verifierPass / RUNS,
    defenderFinding: audit.events.some((event) => event.code === "DEFENDER_FINDING"),
    findingCount: defender.report?.findings?.length ?? 0,
    chainOk: chain.ok === true,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const workspace =
    args.workspace || fs.mkdtempSync(path.join(os.tmpdir(), "vanta-d4-"));
  fs.mkdirSync(workspace, { recursive: true });
  const live = demoLlmConfig();

  const fast = await runProfile(
    workspace,
    "fast-local",
    await createProvider(mockProfile("fast-local", 12, 36, 14)),
    live?.model ?? "fast-local"
  );
  const heavy = await runProfile(
    workspace,
    "heavy-local",
    await createProvider(mockProfile("heavy-local", 48, 120, 64)),
    live?.model ?? "heavy-local"
  );

  const identical =
    fast.policyPassRate === heavy.policyPassRate &&
    fast.verifierPassRate === heavy.verifierPassRate &&
    fast.defenderFinding === heavy.defenderFinding &&
    fast.chainOk === heavy.chainOk;

  const table = [
    "profile      runs  p50ms  p95ms  tokens  policy  verifier",
    ...[fast, heavy].map(
      (row) =>
        `${row.name.padEnd(12)} ${String(row.runCount).padStart(4)}  ${String(row.p50LatencyMs).padStart(5)}  ${String(row.p95LatencyMs).padStart(5)}  ${String(row.tokenCount).padStart(6)}  ${row.policyPassRate.toFixed(2)}    ${row.verifierPassRate.toFixed(2)}`
    ),
  ].join("\n");
  console.log(table);

  const summary = {
    demo: "d4-multi-model-benchmark",
    securityEnforcementIdentical: identical,
    costNote: live
      ? "Live OpenAI-compatible endpoint; cost depends on the configured provider."
      : "Mock profiles report simulated latency and token counts; no billed API cost.",
    profiles: {
      "fast-local": fast,
      "heavy-local": heavy,
    },
    table,
  };

  const out = args.summary || path.join(workspace, "summary.json");
  fs.writeFileSync(out, `${JSON.stringify(summary, null, 2)}\n`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
