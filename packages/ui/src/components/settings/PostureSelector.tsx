import { useState } from "react";
import {
  MODE_LABELS,
  matchingPreset,
  postureChanges,
  type PosturePresetLike,
  type PostureChanges,
} from "../../capabilityGroups.js";
import type { CapMeta, SettingsShape } from "../../types.js";
import { Badge, Button, ConfirmDialog, type ConfirmRequest } from "../primitives.js";

export interface PosturePresetView extends PosturePresetLike {
  id: string;
  summary: string;
}

function ChangeList({ changes, meta }: { changes: PostureChanges; meta: CapMeta[] }) {
  const { capabilities, regulatory } = changes;
  return (
    <div className="space-y-3">
      <ul data-posture-changes className="space-y-1.5">
        {capabilities.map(({ key, from, to }) => (
          <li key={key} data-change={key} className="flex flex-wrap justify-between gap-x-3">
            <span>{meta.find((cap) => cap.key === key)?.label ?? key}</span>
            <span className="text-vp-muted">
              {MODE_LABELS[from]} → <strong className="text-vp-text">{MODE_LABELS[to]}</strong>
            </span>
          </li>
        ))}
        {regulatory ? (
          <li data-change="regulatory" className="flex flex-wrap justify-between gap-x-3">
            <span>Regulatory Mode</span>
            <span className="text-vp-muted">
              {regulatory.from ? "On" : "Off"} →{" "}
              <strong className="text-vp-text">{regulatory.to ? "On" : "Off"}</strong>
            </span>
          </li>
        ) : null}
      </ul>
      {regulatory?.to ? (
        <p className="text-vp-muted">
          Regulatory Mode limits answers to validated sources and pauses every persistent run.
        </p>
      ) : null}
    </div>
  );
}

/** Applying a preset always goes through this, wherever it was chosen. */
export function presetRequest(
  preset: PosturePresetView,
  settings: SettingsShape,
  meta: CapMeta[],
  onApply: (preset: PosturePresetView) => void
): ConfirmRequest {
  return {
    title: `Apply “${preset.label}”?`,
    body: "This is everything that will change. Permissions not listed stay as they are.",
    details: <ChangeList changes={postureChanges(settings, preset)} meta={meta} />,
    confirmLabel: "Apply preset",
    tone: "primary",
    onConfirm: () => onApply(preset),
  };
}

export function PostureSelector({
  presets,
  settings,
  meta,
  disabled,
  onApply,
}: {
  presets: readonly PosturePresetView[];
  settings: SettingsShape;
  meta: CapMeta[];
  disabled: boolean;
  onApply: (preset: PosturePresetView) => void;
}) {
  const [previewId, setPreviewId] = useState("");
  const current = matchingPreset(settings, presets);
  // Worked out from live settings, so the list stays exact while the dialog is open.
  const preview = presets.find((preset) => preset.id === previewId);

  return (
    <section aria-labelledby="posture-title" data-posture-selector>
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="posture-title" className="text-sm font-semibold text-vp-text">
          Start from a preset
        </h3>
        {presets.length > 0 ? (
          <span data-current-posture>
            <Badge tone={current ? "active" : "neutral"}>Current: {current?.label ?? "Custom"}</Badge>
          </span>
        ) : null}
      </div>
      <p className="mt-1 text-xs leading-5 text-vp-muted">
        {presets.length === 0
          ? "Presets could not be loaded. You can still change each permission below."
          : current
            ? "Choosing a preset shows what would change before anything is applied."
            : "Your settings differ from every preset. Applying one replaces them."}
      </p>
      <ul className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
        {presets.map((preset) => {
          const selected = preset === current;
          return (
            <li
              key={preset.id}
              data-preset={preset.id}
              className={`flex flex-col gap-2 rounded-[10px] border p-3.5 ${
                selected ? "border-vp-electric/50 bg-vp-electric/5" : "border-vp-border"
              }`}
            >
              <h4 className="text-sm font-semibold text-vp-text">{preset.label}</h4>
              <p className="flex-1 text-xs leading-5 text-vp-muted">{preset.summary}</p>
              {selected ? (
                <p className="py-1.5 text-xs font-medium text-vp-electric">In use</p>
              ) : (
                <Button
                  size="sm"
                  className="self-start"
                  disabled={disabled}
                  aria-label={`Preview changes for ${preset.label}`}
                  onClick={() => setPreviewId(preset.id)}
                >
                  Preview changes
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      <ConfirmDialog
        onClose={() => setPreviewId("")}
        request={preview ? presetRequest(preview, settings, meta, onApply) : null}
      />
    </section>
  );
}
