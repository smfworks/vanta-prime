import { useState } from "react";
import { parseWorkflowInputs, setWorkflowInput, type WorkflowInputField } from "../workflowsUi.js";
import { Button, Select, TextArea, TextField } from "./primitives.js";

/** A list or object has no simple control, so it is edited as JSON on its own. */
function JsonInput({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint?: string;
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  const [text, setText] = useState(value === undefined ? "" : JSON.stringify(value));
  const [error, setError] = useState("");
  return (
    <TextArea
      label={label}
      hint={hint}
      error={error || undefined}
      mono
      rows={2}
      value={text}
      onChange={(next) => {
        setText(next);
        setError("");
        if (!next.trim()) return onChange(undefined);
        try {
          onChange(JSON.parse(next));
        } catch {
          // Never leave an older value behind text that says something else.
          onChange(undefined);
          setError("Not valid JSON yet, so this is left out.");
        }
      }}
    />
  );
}

/**
 * One field per declared input. The JSON text stays the single record of the
 * values, so switching to the advanced view never loses or changes them.
 */
export function WorkflowInputFields({
  fields,
  json,
  onJson,
  jsonLabel="Inputs as JSON",
}: {
  fields: readonly WorkflowInputField[];
  json: string;
  onJson: (value: string) => void;
  jsonLabel?:string;
}) {
  const [advanced, setAdvanced] = useState(false);
  let inputs: Record<string, unknown> | null = null;
  let problem = "";
  try {
    inputs = parseWorkflowInputs(json);
  } catch (err: unknown) {
    problem = err instanceof Error ? err.message : "Not valid JSON.";
  }
  const showJson = advanced || inputs === null;

  function control(field: WorkflowInputField, current: unknown) {
    const label = field.required ? `${field.name} (required)` : field.name;
    const hint = field.hint || undefined;
    const change = (value: unknown): void => onJson(setWorkflowInput(json, field.name, value));
    switch (field.kind) {
      case "choice":
        return (
          <Select
            label={label}
            value={current === undefined ? "" : JSON.stringify(current)}
            options={[
              { value: "", label: field.required ? "Choose…" : "Not set" },
              ...field.options,
            ]}
            onChange={(value) => change(value ? JSON.parse(value) : undefined)}
          />
        );
      case "json":
        return <JsonInput label={label} hint={hint} value={current} onChange={change} />;
      case "number":
        return (
          <TextField
            label={label}
            hint={hint}
            type="number"
            step={field.integer ? 1 : "any"}
            value={typeof current === "number" ? current : ""}
            onChange={(value) => change(value === "" ? undefined : Number(value))}
          />
        );
      case "text":
        return (
          <TextField
            label={label}
            hint={hint}
            value={typeof current === "string" ? current : ""}
            onChange={(value) => change(value === "" ? undefined : value)}
          />
        );
      default: {
        const exhaustive: never = field.kind;
        return exhaustive;
      }
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-semibold">Inputs</h4>
        <Button
          size="sm"
          aria-pressed={showJson}
          disabled={inputs === null}
          onClick={() => setAdvanced((open) => !open)}
        >
          {showJson ? "Use form fields" : "Edit as JSON"}
        </Button>
      </div>
      {showJson ? (
        <TextArea
          label={jsonLabel}
          data-workflow-inputs="json"
          mono
          rows={5}
          value={json}
          error={problem || undefined}
          onChange={onJson}
        />
      ) : fields.length === 0 ? (
        <p className="text-sm text-vp-muted">This workflow takes no inputs.</p>
      ) : (
        <div className="grid items-start gap-3 sm:grid-cols-2">
          {fields.map((field) => (
            <div key={field.name} data-workflow-field={field.name}>
              {control(field, inputs?.[field.name])}
              {field.kind === "choice" && field.hint ? (
                <p className="mt-1 text-xs text-vp-muted">{field.hint}</p>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
