import { useState, useEffect } from "react";
import { Dialog } from "../ui/Dialog.js";
import { start } from "../../botEditor.js";
import { templates } from "../../botTemplates.js";
import { botHref } from "../../botNavigation.js";
import { IdentityEditor, Preview } from "./IdentityEditor.js";
import { PersonaEditor } from "./PersonaEditor.js";
import { ModelPolicyEditor } from "./ModelPolicyEditor.js";
import { useBots } from "./BotPlatformProvider.js";
export function CreateBot({ done }: { done?: () => void }) {
  const [open, set] = useState(false);
  return (
    <>
      <button className="rounded-lg bg-vp-fill px-3 py-2" onClick={() => set(true)}>
        Create bot
      </button>
      {open && <BotWizard close={() => set(false)} done={done} />}
    </>
  );
}
export function BotWizard({ close, done }: { close: () => void; done?: () => void }) {
  const { client, refresh } = useBots()!;
  const [step, go] = useState(0),
    [draft, set] = useState(start()),
    [selected, select] = useState(0);
  const [pixels, upload] = useState<string>();
  const [operationId] = useState(() => crypto.randomUUID());
  const [error, fail] = useState(""),
    [busy, wait] = useState(false);
  const [skills, available] = useState<string[]>([]),
    [flows, list] = useState<string[]>([]);
  const [skill, pick] = useState(""),
    [workflow, bind] = useState(""),
    [prompt, schedule] = useState("");
  useEffect(() => {
    const params = { botId: "primary" };
    client
      .call<{ catalog: string[] }>("botSkills.list", params)
      .then((r) => available(r.catalog ?? []))
      .catch(() => fail("Skills unavailable"));
    client
      .call<{ catalog: string[] }>("botWorkflows.list", params)
      .then((r) => list(r.catalog ?? []))
      .catch(() => fail("Workflows unavailable"));
  }, [client]);
  const editor = { draft, change: (p: Partial<typeof draft>) => set({ ...draft, ...p }) };
  async function create(paused: boolean) {
    wait(true);
    fail("");
    const {
      identity,
      name,
      description,
      persona,
      systemPrompt,
      model,
      modelSettings,
      capabilities,
    } = draft;
    const bundle = JSON.stringify({
      apiVersion: "vanta.bots/v1",
      kind: "BotBundle",
      avatarPixels: pixels,
      metadata: { ...identity, name, description },
      persona: { ...persona, systemPrompt },
      model: { ...modelSettings, primary: model },
      policy: { capabilities },
      skills: skill ? [{ skillId: skill, enabled: true, source: "shared", configuration: {} }] : [],
      workflows: workflow ? [{ workflowId: workflow, enabled: true, defaultInputs: {} }] : [],
      automations: prompt
        ? [
            {
              name: "Daily check",
              trigger: { kind: "interval", everySeconds: 86400 },
              action: { kind: "prompt", prompt },
            },
          ]
        : [],
    });
    try {
      const result = await client.call<{ agent: { id: string } }>("studio.provision", {
        operationId,
        bundle,
        paused,
      });
      refresh();
      close();
      done?.();
      location.hash = paused
        ? botHref(result.agent.id) + "/studio"
        : botHref(result.agent.id, "chat");
    } catch (e) {
      fail((e as Error).message);
      wait(false);
    }
  }
  return (
    <Dialog title="Create bot" size="lg" onClose={close}>
      <form
        className="bot-editor min-w-0 [overflow-wrap:anywhere]"
        onSubmit={(e) => {
          e.preventDefault();
          if (step < 4) go(step + 1);
        }}
      >
        <p role="status">
          Step {step + 1} of 5 ·{" "}
          {["Starting point", "Identity", "Behavior", "Capabilities", "Review"][step]}
        </p>
        <Preview draft={draft} />
        {step === 0 &&
          templates.map(([name], i) => (
            <button
              type="button"
              key={i}
              aria-pressed={selected === i}
              onClick={() => {
                select(i);
                set(start(i));
                upload(undefined);
              }}
            >
              {name}
            </button>
          ))}
        {step === 1 && <IdentityEditor {...editor} upload={upload} />}
        {step === 2 && (
          <>
            <PersonaEditor {...editor} />
            <ModelPolicyEditor {...editor} />
          </>
        )}
        {step === 3 && (
          <>
            <label>
              Shared skill
              <select value={skill} onChange={(e) => pick(e.target.value)}>
                <option value="">None</option>
                {skills.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <label>
              Workflow
              <select value={workflow} onChange={(e) => bind(e.target.value)}>
                <option value="">None</option>
                {flows.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <label>
              Optional daily prompt (starts disabled)
              <textarea value={prompt} onChange={(e) => schedule(e.target.value)} />
            </label>
          </>
        )}
        {step === 4 && (
          <>
            <p>New private workspace and memory · @{draft.identity.slug}</p>
            <p>{draft.systemPrompt}</p>
            <p>
              {skill} {workflow} {prompt}
            </p>
            <ModelPolicyEditor {...editor} review />
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <button type="button" onClick={close}>
          Cancel
        </button>
        {!!step && (
          <button type="button" disabled={busy} onClick={() => go(step - 1)}>
            Back
          </button>
        )}
        {step < 4 ? (
          <button type="submit">Next</button>
        ) : (
          <>
            <button type="button" disabled={busy} onClick={() => create(true)}>
              Create paused
            </button>
            <button type="button" disabled={busy} onClick={() => create(false)}>
              Create and open chat
            </button>
          </>
        )}
      </form>
    </Dialog>
  );
}
