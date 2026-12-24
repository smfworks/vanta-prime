import { useState } from "react";
import { useResource } from "./useResource.js";
type Job = { name: string; id: string; revision: number; enabled: boolean; nextRunAt?: string };
export function BotAutomations({ botId }: { botId: string }) {
  const { data, run, busy, feedback } = useResource<{ jobs: Job[] }>(botId, "automations.list");
  const [name, set] = useState(""),
    [prompt, edit] = useState(""),
    [seconds, interval] = useState("3600"),
    [cron, expression] = useState(""),
    [timezone, zone] = useState("UTC");
  const trigger = cron
    ? { kind: "cron", expression: cron, timezone }
    : { kind: "interval", everySeconds: Number(seconds) };
  return (
    <fieldset disabled={busy}>
      <legend>Bot automations</legend>
      <label>
        Automation name
        <input value={name} onChange={(e) => set(e.target.value)} />
      </label>
      <label>
        Prompt
        <textarea value={prompt} onChange={(e) => edit(e.target.value)} />
      </label>
      <label>
        Interval in seconds
        <input
          type="number"
          min={60}
          disabled={!!cron}
          value={seconds}
          onChange={(e) => interval(e.target.value)}
        />
      </label>
      <details>
        <summary>Use cron</summary>
        <label>
          Cron expression
          <input value={cron} onChange={(e) => expression(e.target.value)} />
        </label>
        <label>
          Time zone
          <input value={timezone} onChange={(e) => zone(e.target.value)} />
        </label>
      </details>
      <button onClick={() => run("automations.preview", { trigger }, true)}>
        Preview schedule
      </button>
      <button
        disabled={!name.trim() || !prompt.trim()}
        onClick={() =>
          run("automations.create", { name, trigger, action: { kind: "prompt", prompt } })
        }
      >
        Schedule
      </button>
      {data?.jobs.map((j) => {
        const params = { jobId: j.id, expectedRevision: j.revision };
        return (
          <div key={j.id} className="my-3 rounded-xl bg-vp-surface p-3">
            <p>
              {j.name} · {j.enabled ? (j.nextRunAt ?? "Event") : "Paused"}
            </p>
            <button onClick={() => run("automations.update", { ...params, enabled: !j.enabled })}>
              {j.enabled ? "Pause" : "Resume"}
            </button>
            <button
              disabled={!j.enabled}
              onClick={() =>
                run("automations.trigger", { ...params, operationId: crypto.randomUUID() }, true)
              }
            >
              Run now
            </button>
            <button onClick={() => run("automations.history", params, true)}>History</button>
          </div>
        );
      })}
      {feedback}
    </fieldset>
  );
}
