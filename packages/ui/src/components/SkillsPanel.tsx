import type { FormEvent } from "react";
import {
  SKILL_LAYER_LABELS,
  allowedToolsSummary,
  canEditSkill,
  shadowingLabel,
  validationBadge,
  type InvalidSkillShape,
  type SkillSaveShape,
  type SkillSummaryShape,
  type SkillValidateShape,
  type SkillViewShape,
} from "../skillsUi.js";
import { IconPlus, IconRefresh, IconSparkles } from "./icons.js";
import { SectionTitle } from "./primitives.js";

const BADGE_TONES = {
  muted: "border-vp-border/80 bg-vp-void/50 text-vp-muted",
  verified: "border-vp-verified/40 bg-vp-verified/10 text-vp-verified",
  block: "border-vp-block/40 bg-vp-block/10 text-vp-block",
  warn: "border-vp-warn/40 bg-vp-warn/10 text-vp-warn",
} as const;

export function SkillsPanel({
  skills,
  invalidSkills,
  selectedName,
  selectedInvalid,
  view,
  editorOpen,
  editorName,
  editorContent,
  validation,
  validating,
  saving,
  saveResult,
  onRefresh,
  onSelect,
  onSelectInvalid,
  onNew,
  onEdit,
  onEditorName,
  onEditorContent,
  onCancelEdit,
  onSave,
  onOpenSnapshots,
}: {
  skills: SkillSummaryShape[];
  invalidSkills: InvalidSkillShape[];
  selectedName: string;
  selectedInvalid: boolean;
  view: SkillViewShape | null;
  editorOpen: boolean;
  editorName: string;
  editorContent: string;
  validation: SkillValidateShape | null;
  validating: boolean;
  saving: boolean;
  saveResult: SkillSaveShape | null;
  onRefresh: () => void;
  onSelect: (name: string) => void;
  onSelectInvalid: (skill: InvalidSkillShape) => void;
  onNew: () => void;
  onEdit: () => void;
  onEditorName: (value: string) => void;
  onEditorContent: (value: string) => void;
  onCancelEdit: () => void;
  onSave: (event: FormEvent) => void;
  onOpenSnapshots: () => void;
}) {
  const badge = validationBadge(validation, validating);

  return (
    <section id="skills" className="vp-panel overflow-hidden rounded-2xl">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vp-border/70 px-5 py-4">
        <SectionTitle
          icon={<IconSparkles />}
          kicker="Layered skill catalog"
          title="Skills"
          meta={`${skills.length} active · ${invalidSkills.length} invalid`}
        />
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onRefresh}
            className="vp-button-ghost inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-[10px] font-medium"
          >
            <IconRefresh className="h-3.5 w-3.5" /> Refresh
          </button>
          <button
            type="button"
            onClick={onNew}
            className="vp-button-primary inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-[10px] font-semibold"
          >
            <IconPlus className="h-3.5 w-3.5" /> New Skill
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 p-5 xl:grid-cols-12">
        <div className="space-y-4 xl:col-span-5">
          <div>
            <div className="mb-2 text-[9px] font-semibold uppercase tracking-[0.18em] text-vp-muted">
              Active skills
            </div>
            {skills.length === 0 ? (
              <div className="rounded-xl border border-dashed border-vp-border/80 bg-vp-void/30 px-4 py-6 text-center text-[11px] text-vp-muted">
                No active skills discovered.
              </div>
            ) : (
              <div className="space-y-2">
                {skills.map((skill) => {
                  const selected = !selectedInvalid && selectedName === skill.name;
                  const shadowed = shadowingLabel(skill.shadowed);
                  return (
                    <button
                      key={skill.name}
                      type="button"
                      data-skill-name={skill.name}
                      onClick={() => onSelect(skill.name)}
                      className={`w-full rounded-xl border p-3 text-left transition ${
                        selected
                          ? "border-vp-electric/40 bg-vp-electric/10"
                          : "border-vp-border/80 bg-vp-void/35 hover:border-vp-electric/30"
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-medium text-vp-text">{skill.name}</span>
                        <span className="rounded-full border border-vp-electric/30 bg-vp-electric/10 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider text-vp-electric">
                          {SKILL_LAYER_LABELS[skill.layer]}
                        </span>
                        {shadowed ? (
                          <span className="rounded-full border border-vp-warn/40 bg-vp-warn/10 px-1.5 py-0.5 font-mono text-[9px] text-vp-warn">
                            {shadowed}
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-1 text-[11px] text-vp-muted">{skill.description}</div>
                      <div className="mt-1 font-mono text-[9px] text-vp-muted/80">
                        {allowedToolsSummary(skill.allowedTools)}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div>
            <div className="mb-2 text-[9px] font-semibold uppercase tracking-[0.18em] text-vp-warn">
              Invalid skills
            </div>
            {invalidSkills.length === 0 ? (
              <div className="rounded-xl border border-dashed border-vp-border/80 bg-vp-void/30 px-4 py-4 text-center text-[11px] text-vp-muted">
                No invalid skills.
              </div>
            ) : (
              <div className="space-y-2">
                {invalidSkills.map((skill) => {
                  const selected =
                    selectedInvalid &&
                    selectedName === skill.name &&
                    view?.layer === skill.layer;
                  return (
                    <button
                      key={`${skill.layer}:${skill.path}`}
                      type="button"
                      data-invalid-skill={skill.name}
                      onClick={() => onSelectInvalid(skill)}
                      className={`w-full rounded-xl border p-3 text-left transition ${
                        selected
                          ? "border-vp-warn/50 bg-vp-warn/10"
                          : "border-vp-border/80 bg-vp-void/35 hover:border-vp-warn/30"
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-medium text-vp-text">{skill.name}</span>
                        <span className="rounded-full border border-vp-warn/40 bg-vp-warn/10 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider text-vp-warn">
                          {SKILL_LAYER_LABELS[skill.layer]}
                        </span>
                      </div>
                      <div className="mt-1 truncate font-mono text-[9px] text-vp-muted/80">
                        {skill.path}
                      </div>
                      <ul className="mt-2 list-disc space-y-1 pl-4 text-[11px] text-vp-block">
                        {skill.errors.map((error) => (
                          <li key={error}>{error}</li>
                        ))}
                      </ul>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="xl:col-span-7">
          {editorOpen ? (
            <form
              onSubmit={onSave}
              className="space-y-3 rounded-xl border border-vp-border/70 bg-vp-void/35 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[10px] font-semibold uppercase tracking-[0.18em] text-vp-muted">
                  Skill editor
                </div>
                <span
                  data-skill-validation={badge.label}
                  className={`rounded-full border px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider ${BADGE_TONES[badge.tone]}`}
                >
                  {badge.label}
                </span>
              </div>
              <label className="block">
                <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                  Name
                </span>
                <input
                  id="skill-editor-name"
                  value={editorName}
                  onChange={(event) => onEditorName(event.target.value)}
                  className="vp-control w-full rounded-lg px-3 py-2 text-xs"
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                  SKILL.md
                </span>
                <textarea
                  id="skill-editor-content"
                  value={editorContent}
                  onChange={(event) => onEditorContent(event.target.value)}
                  rows={16}
                  className="vp-control w-full rounded-lg px-3 py-2 font-mono text-xs"
                />
              </label>
              {validation && !validation.ok ? (
                <ul
                  data-skill-validation-errors="true"
                  className="list-disc space-y-1 pl-4 text-[11px] text-vp-block"
                >
                  {validation.errors.map((error) => (
                    <li key={error}>{error}</li>
                  ))}
                </ul>
              ) : null}
              {saveResult ? (
                <div
                  data-skill-save-status={saveResult.saved ? "saved" : "blocked"}
                  className={`rounded-lg border px-3 py-2 text-[11px] ${
                    saveResult.saved
                      ? "border-vp-verified/40 bg-vp-verified/10 text-vp-verified"
                      : "border-vp-block/40 bg-vp-block/10 text-vp-block"
                  }`}
                >
                  {saveResult.saved
                    ? `Saved ${saveResult.path ?? editorName}.`
                    : `${saveResult.code ? `${saveResult.code}: ` : ""}${
                        saveResult.blockedReason ?? "Skill was not saved."
                      }`}
                  {saveResult.saved ? (
                    <button
                      type="button"
                      onClick={onOpenSnapshots}
                      className="ml-2 underline decoration-vp-verified/60"
                    >
                      Open Snapshots
                    </button>
                  ) : null}
                </div>
              ) : null}
              <div className="flex items-center justify-between gap-3">
                <span className="font-mono text-[9px] uppercase tracking-wider text-vp-muted/70">
                  Saves go through skills.selfModify and the verification gate.
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={onCancelEdit}
                    className="vp-button-ghost cursor-pointer rounded-lg px-3 py-1.5 text-[10px] font-medium"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving || validating || validation?.ok !== true}
                    className="vp-button-primary cursor-pointer rounded-lg px-4 py-2 text-xs font-semibold disabled:cursor-not-allowed"
                  >
                    {saving ? "Saving…" : "Save"}
                  </button>
                </div>
              </div>
            </form>
          ) : view ? (
            <div className="space-y-3 rounded-xl border border-vp-border/70 bg-vp-void/35 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold text-vp-text">{view.name}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[9px] text-vp-muted">
                    <span className="uppercase tracking-wider">{view.layer}</span>
                    <span>{allowedToolsSummary(view.allowedTools)}</span>
                    {shadowingLabel(view.shadowed) ? (
                      <span className="text-vp-warn">{shadowingLabel(view.shadowed)}</span>
                    ) : null}
                  </div>
                </div>
                {canEditSkill(view.layer) || view.invalid ? (
                  <button
                    type="button"
                    onClick={onEdit}
                    className="vp-button-ghost cursor-pointer rounded-lg px-3 py-1.5 text-[10px] font-medium"
                  >
                    Edit
                  </button>
                ) : (
                  <span className="font-mono text-[9px] uppercase tracking-wider text-vp-muted">
                    Read-only {view.layer} layer
                  </span>
                )}
              </div>
              {view.invalid && view.errors.length > 0 ? (
                <ul className="list-disc space-y-1 pl-4 text-[11px] text-vp-block">
                  {view.errors.map((error) => (
                    <li key={error}>{error}</li>
                  ))}
                </ul>
              ) : null}
              <pre className="vp-scroll max-h-[360px] overflow-auto whitespace-pre-wrap rounded-lg border border-vp-border/70 bg-vp-void/50 p-3 font-mono text-[11px] text-vp-text">
                {view.raw || "(empty SKILL.md)"}
              </pre>
              <div>
                <div className="mb-1 text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                  Resources
                </div>
                {view.resources.length === 0 ? (
                  <div className="text-[11px] text-vp-muted">No extra resources.</div>
                ) : (
                  <ul className="space-y-1 font-mono text-[11px] text-vp-muted">
                    {view.resources.map((resource) => (
                      <li key={resource}>{resource}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-vp-border/80 bg-vp-void/30 px-4 py-10 text-center text-[11px] text-vp-muted">
              Select a skill to view its SKILL.md body and resources, or create a new workspace skill.
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
