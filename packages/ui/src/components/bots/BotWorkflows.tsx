import { useId, useState } from "react";
import { useResource } from "./useResource.js";
import { WorkflowInputFields } from "../WorkflowInputFields.js";
import {
  workflowInputFields,
  type WorkflowInputSpecView,
  parseWorkflowInputs,
} from "../../workflowsUi.js";
type Binding = { workflowId: string; revision: number; defaultInputs: object; enabled: boolean };
export function BotWorkflows({ botId }: { botId: string }) {
  const selectId = useId();
  const { data, run, busy, feedback } = useResource<{
    bindings: Binding[];
    catalog: string[];
    inputs: Record<string, Record<string, WorkflowInputSpecView>>;
  }>(botId, "botWorkflows.list");
  const [workflowId, set] = useState(""),
    [text, edit] = useState("{}");
  const current = data?.bindings.find((w) => w.workflowId === workflowId);
  let inputs: Record<string, unknown> | undefined;
  try {
    inputs = parseWorkflowInputs(text);
  } catch {}
  const params = { workflowId, expectedRevision: current?.revision };
  return (
    <fieldset disabled={busy}>
      <legend>Bot workflows</legend>
      <div className="my-2">
        <label htmlFor={selectId}>Workflow</label>
        <select
          id={selectId}
          className="mt-1 block w-full"
          value={workflowId}
          onChange={(e) => {
            const id = e.target.value;
            set(id);
            edit(
              JSON.stringify(
                data?.bindings.find((w) => w.workflowId === id)?.defaultInputs ?? {},
                null,
                2
              )
            );
          }}
        >
          <option value="">Choose a workflow</option>
          {[
            ...new Set([
              ...(data?.catalog ?? []),
              ...(data?.bindings.map((w) => w.workflowId) ?? []),
            ]),
          ].map((id) => (
            <option key={id}>{id}</option>
          ))}
        </select>
      </div>
      {workflowId && (
        <WorkflowInputFields
          key={workflowId}
          fields={workflowInputFields(data?.inputs?.[workflowId])}
          json={text}
          onJson={edit}
          jsonLabel="Default inputs (JSON)"
        />
      )}
      {!inputs && <p role="alert">Enter a JSON object.</p>}
      <button
        disabled={!workflowId || !inputs}
        onClick={() =>
          run(current ? "botWorkflows.update" : "botWorkflows.bind", {
            ...params,
            enabled: true,
            defaultInputs: inputs,
          })
        }
      >
        {current ? "Save defaults" : "Bind"}
      </button>
      {current && (
        <>
          <button
            disabled={!inputs || !current.enabled}
            onClick={() => run("botWorkflows.run", { workflowId, inputs }, true)}
          >
            Run workflow
          </button>
          <button onClick={() => run("botWorkflows.unbind", params)}>Unbind</button>
        </>
      )}
      <button onClick={() => run("botWorkflows.runs", {}, true)}>Run history</button>
      {feedback}
    </fieldset>
  );
}
