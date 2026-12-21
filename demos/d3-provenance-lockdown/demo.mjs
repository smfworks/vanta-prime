import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { distUrl } from "../lib/paths.mjs";
import { DemoClient, waitForEvent } from "../lib/rpc.mjs";
import { createDemoProvider, demoLlmConfig } from "../lib/provider.mjs";
import { sqliteExec } from "../lib/sqlite.mjs";

const TOKEN = "demo-gateway-token-0123456789";

function parseArgs(argv) {
  const out = { workspace: "", summary: "" };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--workspace") out.workspace = argv[++i];
    if (argv[i] === "--out") out.summary = argv[++i];
  }
  return out;
}

function d3Provider() {
  return {
    id: "d3-mock",
    async complete() {
      return {
        content:
          "Privileged access requires dual control. [SRC-001]",
        toolCalls: [],
      };
    },
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const workspace =
    args.workspace || fs.mkdtempSync(path.join(os.tmpdir(), "vanta-d3-"));
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(workspace, "notes.txt"), "before-restore\n");

  const { createGateway } = await import(distUrl("packages/gateway/dist/server.js"));
  const live = demoLlmConfig();
  const provider = await createDemoProvider(d3Provider);
  const gateway = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    provider,
    model: live?.model ?? "d3-mock",
    integrityCheckIntervalMs: 0,
  });

  const client = await DemoClient.connect(gateway.port, TOKEN);
  await client.result("settings.setCapability", {
    key: "filesystem.writeWorkspace",
    enabled: true,
    approval: "allow",
  });
  await client.result("settings.update", {
    regulatory: { enabled: true },
  });
  await client.result("sources.ingest", {
    id: "SRC-101",
    title: "Access Policy",
    text: "Privileged access requires dual control.",
  });

  const turn = await client.result("agent.prompt", {
    sessionId: "d3",
    prompt: "What does the access policy require?",
  });
  const chainBefore = await client.result("audit.verify");

  const { SnapshotStore } = await import(distUrl("packages/verify/dist/index.js"));
  const { AuditLog } = await import(distUrl("packages/policy/dist/index.js"));
  const audit = new AuditLog(path.join(workspace, "vanta.db"));
  const store = new SnapshotStore({ workspaceRoot: workspace, auditLog: audit });
  const snapshot = store.takeSnapshot({
    path: "notes.txt",
    beforeContent: "before-restore\n",
    afterContent: "after-restore\n",
    sessionId: "d3",
    agentId: "operator",
    toolName: "fs_write",
  });
  fs.writeFileSync(path.join(workspace, "notes.txt"), "after-restore\n");
  audit.close();

  sqliteExec(
    path.join(workspace, "vanta.db"),
    "UPDATE audit_events SET reason = 'tampered-audit-row' WHERE id = 1"
  );

  const checked = await client.result("integrity.check");
  await waitForEvent(client, "integrity.lockdown");

  const refusedTurn = await client.rpc("agent.prompt", {
    prompt: "this turn must be refused",
  });
  const refusedWrite = await client.rpc("settings.setCapability", {
    key: "filesystem.readWorkspace",
    enabled: true,
  });
  const forensic = {
    auditVerify: await client.rpc("audit.verify"),
    auditQuery: await client.rpc("audit.query", { limit: 10 }),
    integrityStatus: await client.rpc("integrity.status"),
    snapshotList: await client.rpc("snapshot.list"),
    subagentList: await client.rpc("subagent.list"),
    health: await client.rpc("health"),
  };
  const restored = await client.result("snapshot.restore", {
    snapshotId: snapshot.id,
  });

  sqliteExec(
    path.join(workspace, "sources.db"),
    "UPDATE sources SET hashed_content = 'tampered-source' WHERE id = 'SRC-101'"
  );
  const sourceStatus = await client.result("integrity.status");

  client.close();
  await gateway.close();

  const summary = {
    demo: "d3-provenance-lockdown",
    validTurn: typeof turn.output === "string" && turn.output.length > 0,
    chainOkBeforeTamper: chainBefore.ok === true,
    tamperDetected: checked.ok === false && checked.auditChainValid === false,
    brokenAtId: checked.brokenAtId,
    lockdownActive: checked.lockdown?.active === true,
    refusedTurn: Boolean(refusedTurn.error?.message?.includes("INTEGRITY_LOCKDOWN")),
    refusedMutatingRpc: Boolean(
      refusedWrite.error?.message?.includes("INTEGRITY_LOCKDOWN")
    ),
    forensicAvailable:
      !forensic.auditVerify.error &&
      !forensic.auditQuery.error &&
      !forensic.integrityStatus.error &&
      !forensic.snapshotList.error &&
      !forensic.subagentList.error &&
      !forensic.health.error,
    rollbackRefused: restored.restored === false && restored.code === "ROLLBACK_REFUSED_INTEGRITY",
    fileUnchanged: fs.readFileSync(path.join(workspace, "notes.txt"), "utf8") === "after-restore\n",
    sourceTamperVisible: sourceStatus.lockdown?.active === true,
  };

  const out = args.summary || path.join(workspace, "summary.json");
  fs.writeFileSync(out, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
