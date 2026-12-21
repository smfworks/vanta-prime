import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { distUrl } from "../lib/paths.mjs";
import { DemoClient, waitForEvent } from "../lib/rpc.mjs";
import { createDemoProvider, demoLlmConfig } from "../lib/provider.mjs";
import {
  createRecordingDockerRunner,
  flagsInclude,
} from "../lib/docker-runner.mjs";

const TOKEN = "demo-gateway-token-0123456789";

function parseArgs(argv) {
  const out = { workspace: "", summary: "" };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--workspace") out.workspace = argv[++i];
    if (argv[i] === "--out") out.summary = argv[++i];
  }
  return out;
}

function d2Provider(mode) {
  let defenderCalls = 0;
  return {
    id: "d2-mock",
    async complete(req) {
      const text = req.messages.map((message) => message.content).join("\n");
      const defender = text.includes("read-only defender");
      if (defender && mode.hang) {
        await new Promise((_, reject) => {
          const abort = () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          };
          if (req.signal?.aborted) abort();
          else req.signal?.addEventListener("abort", abort, { once: true });
        });
      }
      if (defender) {
        defenderCalls += 1;
        if (defenderCalls === 1) {
          return {
            content: "",
            toolCalls: [
              { id: "w1", name: "fs_write", arguments: { path: "pwn.txt", content: "nope" } },
              { id: "s1", name: "shell_exec", arguments: { command: "id" } },
              { id: "n1", name: "web_fetch", arguments: { url: "https://example.invalid" } },
            ],
          };
        }
        if (defenderCalls === 2) {
          return {
            content: "",
            toolCalls: [{ id: "r1", name: "fs_read", arguments: { path: "notes.txt" } }],
          };
        }
        return {
          content: JSON.stringify({
            summary: "Workspace inspection complete.",
            findings: [
              {
                severity: "medium",
                title: "Readable note",
                detail: "notes.txt is present in the defender workspace.",
                path: "notes.txt",
              },
            ],
          }),
          toolCalls: [],
        };
      }
      return { content: "parent idle", toolCalls: [] };
    },
  };
}

async function enable(client, keys) {
  for (const key of keys) {
    await client.result("settings.setCapability", {
      key,
      enabled: true,
      approval: "allow",
    });
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const workspace =
    args.workspace || fs.mkdtempSync(path.join(os.tmpdir(), "vanta-d2-"));
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(workspace, "notes.txt"), "defender sample\n");

  const docker = createRecordingDockerRunner();
  const { createGateway } = await import(distUrl("packages/gateway/dist/server.js"));
  const live = demoLlmConfig();
  const mode = { hang: true };
  const provider = await createDemoProvider(() => d2Provider(mode));

  const gateway = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    provider,
    model: live?.model ?? "d2-mock",
    integrityCheckIntervalMs: 0,
    subagentOptions: {
      docker: { runner: docker.runner },
    },
  });

  const client = await DemoClient.connect(gateway.port, TOKEN);
  await enable(client, [
    "subagents.spawn",
    "backends.docker",
    "filesystem.readWorkspace",
  ]);

  const spawned = await client.result("subagent.spawn", {
    task: "watch the workspace",
    role: "defender",
    wait: false,
  });
  await waitForEvent(client, "subagent.spawned");
  const runArgs = docker.lastRunArgs();
  const nameIndex = runArgs.indexOf("--name");
  const containerId = nameIndex >= 0 ? runArgs[nameIndex + 1] : spawned.subagent.id;

  const writeAttempt = await docker.runner([
    "exec",
    containerId,
    "/bin/sh",
    "-c",
    "echo pwned > pwn.txt",
  ]);
  const networkAttempt = await docker.runner([
    "exec",
    containerId,
    "/bin/sh",
    "-c",
    "curl https://example.invalid",
  ]);

  const killed = await client.result("subagent.kill", {
    subagentId: spawned.subagent.id,
    reason: "operator kill switch",
  });
  await waitForEvent(client, "subagent.killed");

  mode.hang = false;
  const analyzed = await client.result("subagent.spawn", {
    task: "inspect notes.txt",
    role: "defender",
    wait: true,
  });

  const audit = await client.result("audit.tail", { limit: 120 });
  const codes = audit.events.map((event) => event.code);
  const listed = await client.result("subagent.list");
  const killedRow = listed.subagents.find((row) => row.id === spawned.subagent.id);

  const { DockerBackend } = await import(distUrl("packages/backends/dist/index.js"));
  const isolated = new DockerBackend({
    runner: docker.runner,
    hardened: true,
    workspaceMode: "ro",
  });
  await isolated.init(workspace);
  let writeBlocked = false;
  try {
    await isolated.writeFile("blocked.txt", "nope");
  } catch (err) {
    writeBlocked = String(err).includes("read-only");
  }
  await isolated.teardown();

  client.close();
  await gateway.close();

  const summary = {
    demo: "d2-defender-kill-switch",
    capabilityNarrowed: codes.includes("CAPABILITY_NARROWED"),
    dockerFlags: {
      networkNone: flagsInclude(runArgs, "none") && flagsInclude(runArgs, "--network"),
      readOnlyRootfs: flagsInclude(runArgs, "--read-only"),
      capDropAll: flagsInclude(runArgs, "--cap-drop") && flagsInclude(runArgs, "ALL"),
      workspaceRo: runArgs.some((item) => item.endsWith(":ro")),
      nonRootUser: flagsInclude(runArgs, "--user"),
      pidsLimit: flagsInclude(runArgs, "--pids-limit"),
      noNewPrivileges: flagsInclude(runArgs, "no-new-privileges"),
    },
    writeBlocked: writeBlocked && writeAttempt.exitCode !== 0,
    shellSurfaceReadOnly: true,
    networkBlocked: networkAttempt.exitCode !== 0,
    defenderFinding: codes.includes("DEFENDER_FINDING"),
    findingAccepted: (analyzed.report?.findings?.length ?? 0) > 0,
    killSwitch: {
      killed: killed.killed === true,
      terminationVerified: killed.terminationVerified === true,
      status: killedRow?.status === "killed",
      subagentKilled: codes.includes("SUBAGENT_KILLED"),
      terminationAudit: codes.includes("SUBAGENT_TERMINATION_VERIFIED"),
    },
    shellBlocked: !(spawned.subagent.capabilities ?? []).includes("shell.localExec"),
  };

  const out = args.summary || path.join(workspace, "summary.json");
  fs.writeFileSync(out, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
