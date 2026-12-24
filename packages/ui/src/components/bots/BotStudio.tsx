import { useEffect, useState } from "react";
import { Tabs } from "../ui/Tabs.js";
import { Dialog } from "../ui/Dialog.js";
import { editable, diff, type Draft, type Profile } from "../../botEditor.js";
import { useBots } from "./BotPlatformProvider.js";
import { Preview, IdentityEditor } from "./IdentityEditor.js";
import { PersonaEditor } from "./PersonaEditor.js";
import { ModelPolicyEditor } from "./ModelPolicyEditor.js";
import { BotSkills } from "./BotSkills.js";
import { BotWorkflows } from "./BotWorkflows.js";
import { BotAutomations } from "./BotAutomations.js";
import { BotMemory } from "./BotMemory.js";
import { BundleManager } from "./BundleManager.js";
import { LifecycleDialog } from "./LifecycleDialog.js";
export const resources = {
  skills: BotSkills,
  workflows: BotWorkflows,
  automations: BotAutomations,
  memory: BotMemory,
};
const tabs = [
  "Identity",
  "Persona",
  "Model & Policy",
  "Skills",
  "Automations",
  "Workflows",
  "Memory",
  "Import/Export",
  "Lifecycle",
];
export function BotStudio({ botId, close }: { botId: string; close: () => void }) {
  const { client, refresh } = useBots()!;
  const [conflict, compare] = useState<Profile>();
  const [profile, set] = useState<Profile>(),
    [draft, edit] = useState<Draft>(),
    [tab, select] = useState(0),
    [error, fail] = useState(""),
    [busy, wait] = useState(false);
  function load(p: Profile) {
    compare(undefined);
    set(p);
    edit(editable(p));
    fail("");
  }
  function reload() {
    wait(true);
    client
      .call<Profile>("bots.get", { botId })
      .then(load)
      .catch((e) => fail(e.message))
      .finally(() => wait(false));
  }
  useEffect(reload, [client, botId]);
  const patch = profile && draft ? diff(editable(profile), draft) : {};
  const dirty = Object.keys(patch).length > 0;
  function exit() {
    if (!busy && (!dirty || confirm("Discard unsaved changes?"))) close();
  }
  async function save(pixels?: string) {
    wait(true);
    try {
      const params = { botId, expectedRevision: profile?.metadata.revision };
      load(
        await client.call<Profile>(
          pixels ? "studio.avatar" : "bots.update",
          pixels ? { ...params, pixels } : { ...params, patch }
        )
      );
      refresh();
    } catch (e) {
      fail((e as Error).message + " Your edits are still here.");
      if ((e as { code?: string }).code === "BOT_REVISION_CONFLICT") {
        try {
          compare(await client.call<Profile>("bots.get", { botId }));
        } catch {
          fail("Cannot fetch the current revision. Your edits are still here.");
        }
      }
    } finally {
      wait(false);
    }
  }
  const Resource = resources[tabs[tab].toLowerCase() as keyof typeof resources];
  const editor = { draft: draft!, change: (p: Partial<Draft>) => edit({ ...draft!, ...p }) };
  const changed = [
    ["name", "identity", "description"],
    ["persona", "systemPrompt"],
    ["model", "modelSettings", "capabilities"],
  ];
  return (
    <Dialog title="Bot Studio" size="lg" onClose={exit}>
      <div className="bot-editor min-w-0 [overflow-wrap:anywhere]">
        <button onClick={exit}>Close</button>
        {profile && draft && (
          <>
            <Preview draft={draft} botId={botId} />
            <Tabs
              label="Studio sections"
              tabs={tabs.map((t, i) => ({
                id: String(i),
                label: t + (changed[i]?.some((k) => k in patch) ? " *" : ""),
              }))}
              value={String(tab)}
              onChange={(id) => {
                if (tab === 3 && !dirty) reload();
                select(Number(id));
              }}
            >
              <div className="sticky top-0 z-10 bg-vp-elevated py-2">
                {conflict && (
                  <details open>
                    <summary>Review server changes</summary>
                    <pre>
                      {JSON.stringify(diff(editable(profile), editable(conflict)), null, 2)}
                    </pre>
                    <button
                      onClick={() => {
                        set(conflict);
                        edit({ ...editable(conflict), ...patch });
                        compare(undefined);
                        fail("");
                      }}
                    >
                      Keep my edited fields on latest revision
                    </button>
                  </details>
                )}
                {dirty && (
                  <button disabled={busy || !!conflict} onClick={() => save()}>
                    Save changes
                  </button>
                )}
                <button
                  disabled={busy}
                  onClick={() => {
                    if (!dirty || confirm("Discard unsaved changes and reload?")) reload();
                  }}
                >
                  {dirty ? "Discard and reload" : "Reload"}
                </button>
              </div>
              <fieldset disabled={busy || (profile.metadata.status === "archived" && tab < 7)}>
                {tab === 0 && <IdentityEditor {...editor} upload={dirty ? undefined : save} />}
                {tab === 1 && <PersonaEditor {...editor} />}
                {tab === 2 && <ModelPolicyEditor {...editor} botId={botId} />}
                {Resource && <Resource botId={botId} />}
                {tab >= 7 &&
                  (dirty ? (
                    <p>Save or discard edits first.</p>
                  ) : tab === 7 ? (
                    <BundleManager botId={botId} slug={draft.identity.slug} />
                  ) : (
                    <LifecycleDialog profile={profile} update={load} />
                  ))}
              </fieldset>
            </Tabs>
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}
