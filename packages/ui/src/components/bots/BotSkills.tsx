import { useId, useState } from "react";
import { useResource } from "./useResource.js";
type Skill = {
  skillId: string;
  revision: number;
  enabled: boolean;
  source: string;
  configuration: { instructions?: string };
};
export function BotSkills({ botId }: { botId: string }) {
  const { data, run, busy, feedback } = useResource<{ bindings: Skill[]; catalog: string[] }>(
    botId,
    "botSkills.list"
  );
  const catalogId = useId();
  const [skillId, set] = useState(""),
    [source, select] = useState("shared");
  return (
    <fieldset disabled={busy}>
      <legend>Bot skills</legend>
      <p>Changes affect this bot only. Shared skill files stay unchanged.</p>
      <label>
        Source
        <select value={source} onChange={(e) => select(e.target.value)}>
          <option value="shared">Shared</option>
          <option value="local">Local</option>
        </select>
      </label>
      <label>
        Skill ID
        <input list={catalogId} value={skillId} onChange={(e) => set(e.target.value)} />
      </label>
      <datalist id={catalogId}>
        {data?.catalog?.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
      <button
        disabled={!skillId || data?.bindings.some((s) => s.skillId === skillId)}
        onClick={() => run("botSkills.attach", { source, skillId })}
      >
        Attach
      </button>
      {data?.bindings.map((s) => {
        const params = { skillId: s.skillId, expectedRevision: s.revision };
        return (
          <form
            key={s.skillId + s.revision}
            className="my-3 rounded-xl bg-vp-surface p-3"
            onSubmit={(e) => {
              e.preventDefault();
              run("botSkills.update", {
                ...params,
                configuration: { instructions: new FormData(e.currentTarget).get("instructions") },
              });
            }}
          >
            <strong>
              {s.skillId} · {s.source}
            </strong>
            <label>
              Skill instructions
              <textarea
                name="instructions"
                maxLength={1024}
                defaultValue={s.configuration.instructions}
              />
            </label>
            <button>Save configuration</button>
            <button
              type="button"
              onClick={() => run("botSkills.update", { ...params, enabled: !s.enabled })}
            >
              {s.enabled ? "Disable" : "Enable"}
            </button>
            <button type="button" onClick={() => run("botSkills.detach", params)}>
              Detach
            </button>
          </form>
        );
      })}
      {feedback}
    </fieldset>
  );
}
