import { useEffect, useState } from "react";
import type { Profile } from "../../botEditor.js";
import { botHref } from "../../botNavigation.js";
import { useBots } from "./BotPlatformProvider.js";
export function LifecycleDialog({
  profile,
  update,
}: {
  profile: Profile;
  update: (profile: Profile) => void;
}) {
  const { client, refresh } = useBots()!;
  const botId = profile.agent.id,
    { revision: expectedRevision, status } = profile.metadata;
  const [busy, wait] = useState(false),
    [operationId] = useState(() => crypto.randomUUID());
  const [report, set] = useState<{
      revision: number;
      active: unknown[];
      pendingApprovals: string[];
      routes: string[];
      skills: string[];
      workflows: string[];
      jobs: string[];
      retention: string;
    }>(),
    [confirmation, confirmId] = useState(""),
    [error, fail] = useState("");
  useEffect(() => {
    let live = true;
    client
      .call<NonNullable<typeof report>>("studio.impact", { botId })
      .then((v) => live && set(v))
      .catch(() => live && fail("Cannot load impact"));
    return () => {
      live = false;
    };
  }, [client, botId, expectedRevision]);
  async function act(
    method:
      | "bots.archive"
      | "bots.pause"
      | "bots.resume"
      | "bots.restore"
      | "studio.clone"
      | "studio.delete",
    stopActive = false
  ) {
    wait(true);
    fail("");
    try {
      const params = { botId, expectedRevision };
      const result = await client.call<Profile>(
        method,
        method === "studio.clone"
          ? { botId, operationId }
          : method === "studio.delete"
            ? { ...params, confirmation }
            : stopActive
              ? { ...params, stopActive }
              : params
      );
      refresh();
      if (method === "studio.delete") location.hash = "#/fleet";
      else if (method === "studio.clone") location.hash = botHref(result.agent.id);
      else update(result);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  }
  return (
    <fieldset disabled={busy}>
      <legend>Resource impact</legend>
      {report && (
        <div className="space-y-2 rounded-xl bg-vp-surface p-4 [overflow-wrap:anywhere]">
          <p>
            {report.active.length} active runs · {report.pendingApprovals.length} pending approvals
          </p>
          <p>Skills · {report.skills.join(", ") || "None"}</p>
          <p>Workflows · {report.workflows.join(", ") || "None"}</p>
          <p>Jobs · {report.jobs.join(", ") || "None"}</p>
          <p>Routing rules · {report.routes.join(", ") || "None"}</p>
          <p>On deletion · {report.retention}</p>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <button onClick={() => act("studio.clone")}>Clone</button>
      {botId !== "primary" &&
        report?.revision === expectedRevision &&
        (status === "archived" ? (
          <>
            <button onClick={() => act("bots.restore")}>Restore paused</button>
            <label>
              Type {botId} to confirm deletion
              <input value={confirmation} onChange={(e) => confirmId(e.target.value)} />
            </label>
            <button disabled={confirmation !== botId} onClick={() => act("studio.delete")}>
              Delete bot
            </button>
          </>
        ) : (
          <>
            <button onClick={() => act(status === "active" ? "bots.pause" : "bots.resume")}>
              {status === "active" ? "Pause" : "Resume"}
            </button>
            {status === "active" && !!report.active.length && (
              <button onClick={() => act("bots.pause", true)}>Pause and stop active work</button>
            )}
            <button onClick={() => act("bots.archive")}>Archive</button>
          </>
        ))}
    </fieldset>
  );
}
