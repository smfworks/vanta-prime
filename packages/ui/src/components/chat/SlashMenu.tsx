import { useEffect, useImperativeHandle, useState, type Ref, type KeyboardEvent } from "react";
import { insertCommand, slashQuery } from "../../composerCommands.js";
import { templates } from "../../promptTemplates.js";
import { useResource } from "../bots/useResource.js";
import { BotResourceLink } from "../bots/BotResourceLink.js";
import { parseWorkflowInputs } from "../../workflowsUi.js";
export type Menu = { key: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean; open: boolean };
export function SlashMenu({
  botId,
  text,
  caret,
  change,
  menu,
}: {
  botId: string;
  text: string;
  caret: number;
  change: (text: string) => void;
  menu: Ref<Menu>;
}) {
  const skills = useResource<{ bindings: { enabled: boolean; skillId: string }[] }>(
    botId,
    "botSkills.list"
  );
  const workflows = useResource<{
    bindings: { enabled: boolean; workflowId: string; defaultInputs: object }[];
  }>(botId, "botWorkflows.list");
  const [index, select] = useState(0),
    [hidden, hide] = useState<string>(),
    [workflow, choose] = useState(""),
    [inputs, edit] = useState("{}");
  useEffect(() => {
    hide(undefined);
    select(0);
  }, [text]);
  const query = slashQuery(text, caret);
  function insert(value: string) {
    change(insertCommand(text, caret, query ?? "", value));
    select(0);
    requestAnimationFrame(() => {
      const box = document.querySelector<HTMLTextAreaElement>("#chat-message");
      const at = caret - (query?.length ?? 0) - 1 + value.length;
      box?.focus();
      box?.setSelectionRange(at, at);
    });
  }
  const commands = [
    { label: "clear", run: () => change("") },
    { label: "quote", run: () => insert("> ") },
    { label: "code", run: () => insert("```\n\n```") },
    ...templates.map((t) => ({ label: t, run: () => insert(t + ": ") })),
    ...(skills.data?.bindings ?? [])
      .filter((b) => b.enabled)
      .map((b) => ({
        label: "Skill " + b.skillId,
        run: () => insert("Use skill " + b.skillId + ": "),
      })),
    ...(workflows.data?.bindings ?? [])
      .filter((b) => b.enabled)
      .map((b) => ({
        label: "Workflow " + b.workflowId,
        run: () => {
          choose(b.workflowId);
          edit(JSON.stringify(b.defaultInputs));
          insert("");
        },
      })),
  ].filter((c) => query !== undefined && hidden !== text && c.label.toLowerCase().includes(query));
  const count = commands.length;
  const current = index % count;
  useEffect(() => {
    if (count)
      document
        .querySelector("[data-command][aria-current=true]")
        ?.scrollIntoView({ block: "nearest" });
  }, [count, current]);
  useImperativeHandle(menu, () => ({
    open: count > 0,
    key: (e) => {
      if (!count || e.nativeEvent.isComposing) return false;
      if (e.key === "Escape") hide(text);
      else if (e.key === "ArrowDown" || e.key === "ArrowUp")
        select((current + (e.key === "ArrowDown" ? 1 : count - 1)) % count);
      else if ((e.key === "Enter" && !e.shiftKey) || (e.key === "Tab" && count === 1))
        commands[current]?.run();
      else return false;
      e.preventDefault();
      return true;
    },
  }));
  let parsed: ReturnType<typeof parseWorkflowInputs> | undefined;
  try {
    parsed = parseWorkflowInputs(inputs);
  } catch {}
  return (
    <>
      {count > 0 && (
        <div className="max-h-40 overflow-auto text-sm" aria-label="Commands" role="group">
          {commands.map((c, i) => (
            <button
              data-command
              key={c.label}
              type="button"
              aria-current={i === current}
              className="block w-full rounded p-1 text-left aria-[current=true]:bg-vp-fill"
              onClick={c.run}
            >
              /{c.label}
            </button>
          ))}
          <BotResourceLink section="skills" id={botId} />
          <BotResourceLink section="workflows" id={botId} />
        </div>
      )}
      {workflow && (
        <div>
          <label htmlFor="chat-inputs">{workflow} inputs (JSON)</label>
          <input
            className="vp-control"
            id="chat-inputs"
            value={inputs}
            onChange={(e) => edit(e.target.value)}
          />
          <button
            type="button"
            disabled={!parsed || workflows.busy}
            onClick={() =>
              workflows.run("botWorkflows.run", { workflowId: workflow, inputs: parsed }, true)
            }
          >
            Run workflow
          </button>
          <button type="button" onClick={() => choose("")}>
            Close workflow
          </button>
          {workflows.feedback}
        </div>
      )}
    </>
  );
}
