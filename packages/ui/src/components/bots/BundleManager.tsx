import { useState } from "react";
import { bundleName, download } from "../../botBundleUi.js";
import { botHref } from "../../botNavigation.js";
import { useBots } from "./BotPlatformProvider.js";
type Report = {
  valid: boolean;
  unresolved: string[];
  permissions: { key: string; requested: string; effective: string }[];
  conflict: string | null;
};
export function BundleManager({ botId, slug }: { botId: string; slug: string }) {
  const { client, refresh } = useBots()!;
  const [text, set] = useState(""),
    [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const [report, show] = useState<Report & { operationId: string }>();
  function edit(value: string) {
    set(value);
    show(undefined);
    fail("");
  }
  async function act(action: string) {
    wait(true);
    fail("");
    try {
      if (action === "preview") {
        const value = await client.call<Report>("studio.preview", { bundle: text });
        show({ ...value, operationId: crypto.randomUUID() });
      } else if (action === "apply" && report) {
        const result = await client.call<{ agent: { id: string } }>("studio.apply", {
          bundle: text,
          operationId: report.operationId,
        });
        refresh();
        location.hash = botHref(result.agent.id) + "/studio";
      } else {
        const { bundle } = await client.call<{ bundle: string }>("studio.export", {
          botId,
          format: action,
        });
        edit(bundle);
        download(bundleName(slug, action === "yaml"), bundle);
      }
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  }
  return (
    <fieldset disabled={busy}>
      <legend>Portable bundle</legend>
      <button onClick={() => act("json")}>Export JSON</button>
      <button onClick={() => act("yaml")}>Export YAML</button>
      <label>
        Import file
        <input
          type="file"
          accept=".json,.yaml,.yml"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (f)
              if (f.size > 180000) fail("File too large");
              else edit(await f.text());
          }}
        />
      </label>
      <label>
        Bundle manifest
        <textarea rows={6} value={text} onChange={(e) => edit(e.target.value)} />
      </label>
      <button onClick={() => act("preview")}>Validate and preview</button>
      {error && <p role="alert">{error}</p>}
      {report && (
        <>
          <p>Imported bots start paused. Automations start disabled.</p>
          <p role="status">{report.conflict || "No handle conflict"}</p>
          <p>Unresolved references · {report.unresolved.join(", ") || "None"}</p>
          <h3>Requested and effective permissions</h3>
          {report.permissions.length ? (
            report.permissions.map((p) => (
              <p key={p.key}>
                {p.key} · {p.requested} → {p.effective}
              </p>
            ))
          ) : (
            <p>No permissions requested</p>
          )}
          <button
            disabled={!report.valid || !!report.unresolved.length}
            onClick={() => act("apply")}
          >
            Apply import
          </button>
        </>
      )}
    </fieldset>
  );
}
