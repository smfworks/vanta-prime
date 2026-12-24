import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import { AgentProfileStore } from "@vanta-prime/agents";
import { botHandlers } from "../botHandlers.js";
import { handleBotHttp } from "../botHttp.js";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BOT_METHODS_V1 } from "../botApi.js";
import { createGateway } from "../server.js";

it("negotiates the independent profile contract and shares HTTP and RPC revisions", async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "bot-api-"));
  const token = randomUUID();
  const gateway = await createGateway({
    workspaceRoot,
    token,
    port: 0,
    integrityCheckIntervalMs: 0,
  });
  try {
    const base = `http://${gateway.host}:${gateway.port}/api/bots/v1`;
    const headers = {
      authorization: "Bearer " + token,
      "content-type": "application/json",
    };
    const methods = [
      "bots.list",
      "bots.get",
      "bots.create",
      "bots.update",
      "bots.pause",
      "bots.resume",
      "bots.archive",
      "bots.restore",
    ];
    expect(BOT_METHODS_V1).toEqual(methods);
    expect(gateway.rpcMethods.filter((m) => m.startsWith("bots."))).toEqual([]);
    expect((await fetch(base + "/capabilities")).status).toBe(401);
    expect(
      await (await fetch(base + "/capabilities", { headers })).json(),
    ).toMatchObject({
      apiVersion: "vanta.bots/v1",
      features: { profiles: true },
      methods,
    });
    const rpc = (method: string, params: object) =>
      fetch(base + "/rpc", {
        headers,
        method: "POST",
        body: JSON.stringify({ id: 1, method, params }),
      });
    const request = {
      operationId: randomUUID(),
      profile: { id: "review" },
      templateId: "code-reviewer",
    };
    for (let i = 0; i < 2; i++)
      expect(await (await rpc("bots.create", request)).json()).toMatchObject({
        result: { metadata: { revision: 1 } },
      });
    expect(
      await (await fetch(base + "/bots/review", { headers })).json(),
    ).toMatchObject({ agent: { name: "Code Reviewer" } });
    const edit = {
      botId: "review",
      expectedRevision: 1,
      patch: { name: "Reviewer" },
    };
    expect((await rpc("bots.update", edit)).status).toBe(200);
    expect(await (await rpc("bots.update", edit)).json()).toMatchObject({
      error: { code: "BOT_REVISION_CONFLICT", currentRevision: 2 },
    });
    expect((await rpc("agents.list", {})).status).toBe(404);
  } finally {
    await gateway.close();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

it("dispatches only registered methods and enforces integrity before writes", async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "bot-dispatch-"));
  const store = new AgentProfileStore({ workspaceRoot });
  try {
    const handlers = botHandlers(store.bots);
    expect(Object.keys(handlers)).toEqual(BOT_METHODS_V1);
    let locked = true;
    async function send(method: string, url: string, body?: object) {
      const request = Object.assign(
        Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []),
        {
          method,
          url: "/api/bots/v1" + url,
        },
      );
      let response;
      await handleBotHttp(
        request as unknown as IncomingMessage,
        handlers,
        () => {
          if (locked) throw new Error("Unavailable");
        },
        (status, payload) => {
          response = { status, payload };
        },
      );
      return response;
    }
    const create = {
      operationId: "create",
      templateId: "ops-monitor",
      profile: { id: "monitor" },
    };
    expect(await send("POST", "/bots", create)).toMatchObject({ status: 403 });
    expect(store.list()).toEqual([]);
    locked = false;
    expect(
      await send("POST", "/rpc", { method: "bots.create", params: create }),
    ).toMatchObject({
      status: 200,
      payload: { result: { metadata: { revision: 1 } } },
    });
    expect(
      await send("POST", "/bots/monitor/pause", { expectedRevision: 1 }),
    ).toMatchObject({
      status: 200,
      payload: { metadata: { revision: 2, status: "paused" } },
    });
    expect(
      await send("PATCH", "/bots/monitor", {
        expectedRevision: 1,
        patch: { name: "Monitor" },
      }),
    ).toMatchObject({
      status: 409,
      payload: { error: { currentRevision: 2 } },
    });
    expect(await send("GET", "/bots/monitor")).toMatchObject({
      status: 200,
      payload: { agent: { enabled: false } },
    });
    expect(await send("POST", "/rpc", { method: "constructor" })).toMatchObject(
      { status: 404 },
    );
  } finally {
    store.close();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
