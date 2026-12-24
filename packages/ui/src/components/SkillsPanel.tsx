import { BotResourceLink } from "./bots/BotResourceLink.js";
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
import { IconPlus, IconRefresh } from "./icons.js";
import { Badge, Button, Card, EmptyState, StatusBadge } from "./primitives.js";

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
    <Card
      id="skills"
      title="Skills"
      description="Written instructions your agents load when a task needs them."
      actions={
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={onRefresh}>
            <IconRefresh className="h-3.5 w-3.5" /> Refresh
          </Button>
          <Button size="sm" variant="primary" onClick={onNew}>
            <IconPlus className="h-3.5 w-3.5" /> New skill
          </Button>
        </div>
      }
    >
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        <div className="space-y-4 xl:col-span-5">
          <div>
            <h3 className="mb-2 text-sm font-semibold">Active skills</h3>
            <BotResourceLink section="skills" />
            {skills.length === 0 ? (
              <EmptyState title="No active skills discovered" />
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
                      className={`w-full rounded-[10px] border p-3 text-left transition ${
                        selected
                          ? "border-vp-electric/40 bg-vp-electric/10"
                          : "border-vp-border hover:border-vp-electric/40"
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-vp-text">{skill.name}</span>
                        <Badge>{SKILL_LAYER_LABELS[skill.layer]}</Badge>
                        {shadowed ? <Badge>{shadowed}</Badge> : null}
                      </div>
                      <div className="mt-1 text-xs text-vp-muted">{skill.description}</div>
                      <div className="mt-1 font-mono text-xs text-vp-muted">
                        {allowedToolsSummary(skill.allowedTools)}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div>
            <h3 className="mb-2 text-sm font-semibold">Invalid skills</h3>
            {invalidSkills.length === 0 ? (
              <EmptyState title="No invalid skills" />
            ) : (
              <div className="space-y-2">
                {invalidSkills.map((skill) => {
                  const selected =
                    selectedInvalid && selectedName === skill.name && view?.layer === skill.layer;
                  return (
                    <button
                      key={`${skill.layer}:${skill.path}`}
                      type="button"
                      data-invalid-skill={skill.name}
                      onClick={() => onSelectInvalid(skill)}
                      className={`w-full rounded-[10px] border p-3 text-left transition ${
                        selected
                          ? "border-vp-warn/50 bg-vp-warn/10"
                          : "border-vp-border hover:border-vp-warn/40"
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-vp-text">{skill.name}</span>
                        <Badge tone="attention">{SKILL_LAYER_LABELS[skill.layer]}</Badge>
                      </div>
                      <div className="mt-1 truncate font-mono text-xs text-vp-muted">
                        {skill.path}
                      </div>
                      <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-vp-block">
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
              className="space-y-3 rounded-[10px] border border-vp-border p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-vp-muted">Skill editor</div>
                <span data-skill-validation={badge.label}>
                  <StatusBadge status={badge.label} tone={badge.tone} />
                </span>
              </div>
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-vp-muted">Name</span>
                <input
                  id="skill-editor-name"
                  value={editorName}
                  onChange={(event) => onEditorName(event.target.value)}
                  className="vp-control w-full rounded-md px-3 py-2 text-xs"
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-vp-muted">SKILL.md</span>
                <textarea
                  id="skill-editor-content"
                  value={editorContent}
                  onChange={(event) => onEditorContent(event.target.value)}
                  rows={16}
                  className="vp-control w-full rounded-md px-3 py-2 font-mono text-xs"
                />
              </label>
              {validation && !validation.ok ? (
                <ul
                  data-skill-validation-errors="true"
                  className="list-disc space-y-1 pl-4 text-xs text-vp-block"
                >
                  {validation.errors.map((error) => (
                    <li key={error}>{error}</li>
                  ))}
                </ul>
              ) : null}
              {saveResult ? (
                <div
                  data-skill-save-status={saveResult.saved ? "saved" : "blocked"}
                  className={`rounded-md border px-3 py-2 text-xs ${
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
                      className="ml-2 cursor-pointer underline"
                    >
                      Open Snapshots
                    </button>
                  ) : null}
                </div>
              ) : null}
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-vp-muted">
                  Saving needs the skill editing permission and passes a safety check first.
                </span>
                <div className="flex gap-2">
                  <Button size="sm" onClick={onCancelEdit}>
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    size="sm"
                    variant="primary"
                    disabled={saving || validating || validation?.ok !== true}
                  >
                    {saving ? "Saving…" : "Save"}
                  </Button>
                </div>
              </div>
            </form>
          ) : view ? (
            <div className="space-y-3 rounded-[10px] border border-vp-border p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold text-vp-text">{view.name}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-xs text-vp-muted">
                    <span className="">{view.layer}</span>
                    <span>{allowedToolsSummary(view.allowedTools)}</span>
                    {shadowingLabel(view.shadowed) ? (
                      <span className="text-vp-warn">{shadowingLabel(view.shadowed)}</span>
                    ) : null}
                  </div>
                </div>
                {canEditSkill(view.layer) || view.invalid ? (
                  <Button size="sm" onClick={onEdit}>
                    Edit
                  </Button>
                ) : (
                  <span className="text-xs text-vp-muted">Read-only {view.layer} layer</span>
                )}
              </div>
              {view.invalid && view.errors.length > 0 ? (
                <ul className="list-disc space-y-1 pl-4 text-xs text-vp-block">
                  {view.errors.map((error) => (
                    <li key={error}>{error}</li>
                  ))}
                </ul>
              ) : null}
              <pre
                tabIndex={0}
                aria-label="SKILL.md"
                className="vp-scroll max-h-[360px] overflow-auto whitespace-pre-wrap rounded-md border border-vp-border p-3 font-mono text-xs text-vp-text"
              >
                {view.raw || "(empty SKILL.md)"}
              </pre>
              <div>
                <div className="mb-1 text-xs font-semibold text-vp-muted">Resources</div>
                {view.resources.length === 0 ? (
                  <div className="text-xs text-vp-muted">No extra resources.</div>
                ) : (
                  <ul className="space-y-1 font-mono text-xs text-vp-muted">
                    {view.resources.map((resource) => (
                      <li key={resource}>{resource}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          ) : (
            <EmptyState title="No skill selected">
              Select a skill to read it, or create a new one in this workspace.
            </EmptyState>
          )}
        </div>
      </div>
    </Card>
  );
}
