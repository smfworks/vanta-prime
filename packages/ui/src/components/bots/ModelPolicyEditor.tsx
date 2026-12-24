import { useState, useEffect } from "react";
import type { Editor, Model } from "../../botEditor.js";
import { useBots } from "./BotPlatformProvider.js";
type Policy = { providers: { id: string; model: string }[]; modes: Record<string, string> };
export function ModelPolicyEditor({
  draft: d,
  change,
  botId = "primary",
  review = false,
}: Editor & { botId?: string; review?: boolean }) {
  const { client } = useBots()!;
  const [policy, set] = useState<Policy>();
  useEffect(() => {
    let live = true;
    client
      .call<Policy>("studio.policy", { botId, capabilities: d.capabilities })
      .then((v) => live && set(v))
      .catch(() => live && set(undefined));
    return () => {
      live = false;
    };
  }, [client, botId, d.capabilities]);
  function target(name: string, value: Model | null, update: (m: Model | null) => void) {
    return (
      <div className="grid gap-2 sm:grid-cols-2">
        <label>
          {name} provider
          <select
            value={value?.providerId ?? ""}
            onChange={(e) => {
              const p = policy?.providers.find((p) => p.id === e.target.value);
              update(p ? { providerId: p.id, modelId: p.model } : null);
            }}
          >
            <option value="">Default</option>
            {policy?.providers.map((p) => (
              <option key={p.id}>{p.id}</option>
            ))}
          </select>
        </label>
        {value && (
          <label>
            {name} model
            <input
              required
              value={value.modelId}
              onChange={(e) => update({ ...value, modelId: e.target.value })}
            />
          </label>
        )}
      </div>
    );
  }
  const settings = d.modelSettings;
  return (
    <>
      {!review && (
        <>
          <label>
            Context limit
            <input
              type="number"
              min={1}
              value={settings.contextLimit ?? ""}
              onChange={(e) =>
                change({
                  modelSettings: {
                    ...settings,
                    contextLimit: e.target.value ? Number(e.target.value) : undefined,
                  },
                })
              }
            />
          </label>
          {target("Primary", d.model, (model) => change({ model }))}
          {settings.fallbacks
            .concat(settings.fallbacks.length < 5 ? [{ providerId: "", modelId: "" }] : [])
            .map((m, i) => (
              <div key={i}>
                {target("Fallback " + (i + 1), m.providerId ? m : null, (v) => {
                  const fallbacks = settings.fallbacks.slice();
                  if (v) fallbacks[i] = v;
                  else fallbacks.splice(i, 1);
                  change({ modelSettings: { ...settings, fallbacks } });
                })}
              </div>
            ))}
        </>
      )}
      <details open={review}>
        <summary>Effective permissions</summary>
        {!policy && <p>Permission preview unavailable</p>}
        {Object.entries(policy?.modes ?? {}).map(([key, mode]) => {
          const grant = d.capabilities[key];
          return (
            <div key={key} className="flex flex-wrap items-center justify-between gap-2 py-1">
              <span>
                {key} · {mode}
              </span>
              {!review && (
                <select
                  aria-label={key}
                  value={grant?.enabled ? grant.approval : "off"}
                  onChange={(e) =>
                    change({
                      capabilities: {
                        ...d.capabilities,
                        [key]: {
                          enabled: e.target.value !== "off",
                          approval: e.target.value === "allow" ? "allow" : "ask",
                        },
                      },
                    })
                  }
                >
                  <option value="off">Off</option>
                  <option value="ask">Ask</option>
                  <option value="allow">Allow</option>
                </select>
              )}
            </div>
          );
        })}
      </details>
    </>
  );
}
