import type { Editor } from "../../botEditor.js";
export function PersonaEditor({ draft: d, change }: Editor) {
  const p = d.persona;
  return (
    <>
      <label>
        System instructions (SOUL)
        <textarea
          rows={10}
          required
          maxLength={32000}
          value={d.systemPrompt}
          onChange={(e) => change({ systemPrompt: e.target.value })}
        />
      </label>
      <label>
        Response style
        <input
          maxLength={512}
          value={p.responseStyle ?? ""}
          onChange={(e) => change({ persona: { ...p, responseStyle: e.target.value } })}
        />
      </label>
      {(["guardrails", "starterPrompts"] as const).map((k) => (
        <label key={k}>
          {k === "guardrails" ? "Guardrails" : "Starter prompts"} (one per line)
          <textarea
            value={p[k].join("\n")}
            onChange={(e) =>
              change({ persona: { ...p, [k]: e.target.value ? e.target.value.split("\n") : [] } })
            }
          />
        </label>
      ))}
      <details>
        <summary>Preview instructions</summary>
        <p className="whitespace-pre-wrap">
          {[d.systemPrompt, p.responseStyle, ...p.guardrails].join("\n")}
        </p>
      </details>
    </>
  );
}
