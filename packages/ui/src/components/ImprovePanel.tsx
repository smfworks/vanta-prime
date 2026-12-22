import { useMemo, useState } from "react";
import {
  pipelineItems,
  shortHash,
  statusTone,
  type ImproveCandidateRecord,
  type ImproveCandidateView,
  type ImproveEvidenceRow,
  type ImproveLessonRecord,
  type ImprovePromotionRecord,
  type ImproveTab,
  type PipelineStage,
} from "../improveUi.js";
import {
  ImprovementPipeline,
  PipelineStages,
  UntrustedNote,
  type PipelineActions,
  type PipelineLockdown,
} from "./activity/ImprovementPipeline.js";
import { IconBolt, IconRefresh } from "./icons.js";
import { Badge, Button, EmptyState, SectionTitle, type Tone } from "./primitives.js";

const TONES: Record<ReturnType<typeof statusTone>, Tone> = {
  muted: "neutral",
  verified: "success",
  block: "danger",
  warn: "attention",
};

function StatusBadge({ status }: { status: string }) {
  return <Badge tone={TONES[statusTone(status)]}>{status.replaceAll("_", " ")}</Badge>;
}

function IntegrityBadge({ ok }: { ok: boolean }) {
  return <Badge tone={ok ? "success" : "danger"}>{ok ? "Hash verified" : "Hash mismatch"}</Badge>;
}

const TABS = [
  ["proposals", "Proposals"],
  ["evidence", "Evidence"],
  ["lessons", "Lessons"],
] as const;

export function ImprovePanel({
  lockdown,
  evidence,
  lessons,
  candidates,
  promotions,
  selectedCandidate,
  selectedEvidence,
  selectedLesson,
  busy,
  onRefresh,
  onSelectCandidate,
  onSelectEvidence,
  onSelectLesson,
  actions,
}: {
  lockdown: PipelineLockdown;
  evidence: ImproveEvidenceRow[];
  lessons: ImproveLessonRecord[];
  candidates: ImproveCandidateRecord[];
  promotions: ImprovePromotionRecord[];
  selectedCandidate: ImproveCandidateView | null;
  selectedEvidence: ImproveEvidenceRow | null;
  selectedLesson: ImproveLessonRecord | null;
  busy: boolean;
  onRefresh: () => void;
  onSelectCandidate: (candidateId: string) => void;
  onSelectEvidence: (evidenceId: string) => void;
  onSelectLesson: (lessonId: string) => void;
  actions: PipelineActions;
}) {
  const [tab, setTab] = useState<ImproveTab>("proposals");
  /** Set while the list shows only one step. */
  const [stage, setStage] = useState<PipelineStage | null>(null);
  const items = useMemo(() => pipelineItems(candidates, promotions), [candidates, promotions]);

  function openTab(next: ImproveTab): void {
    setTab(next);
    setStage(null);
  }

  return (
    <section id="improve" className="vp-panel overflow-hidden rounded-2xl">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vp-border/70 px-5 py-4">
        <SectionTitle
          icon={<IconBolt />}
          kicker="The agent learns from failures. Nothing changes without your approval."
          title="Improvements"
        />
        <Button size="sm" onClick={onRefresh}>
          <IconRefresh className="h-3.5 w-3.5" /> Refresh
        </Button>
      </div>

      <div className="space-y-4 p-4 sm:p-5">
        {lockdown.active ? (
          <p
            data-improve-lockdown="panel"
            className="rounded-[10px] border border-vp-block/40 bg-vp-block/10 px-4 py-3 text-sm"
          >
            Integrity lockdown is active, so probes and approvals are blocked.{" "}
            {lockdown.restoreBlocked ?? "You can still roll back a live improvement."}
          </p>
        ) : null}

        <PipelineStages
          items={items}
          evidenceCount={evidence.length}
          lessonCount={lessons.filter((lesson) => lesson.status !== "archived").length}
          selected={tab === "evidence" ? "evidence" : tab === "lessons" ? "lesson" : stage}
          onSelect={(next) => {
            if (next === "evidence") openTab("evidence");
            else if (next === "lesson") openTab("lessons");
            else {
              setTab("proposals");
              setStage((current) => (current === next ? null : next));
            }
          }}
        />

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap gap-2" role="tablist" aria-label="Improve views">
            {TABS.map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                onClick={() => openTab(id)}
                className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-medium ${
                  tab === id
                    ? "border border-vp-electric/40 bg-vp-electric/10 text-vp-electric"
                    : "vp-button-ghost"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          {stage ? (
            <Button size="sm" onClick={() => setStage(null)}>
              Show all proposals
            </Button>
          ) : null}
        </div>

        {tab === "proposals" ? (
          <ImprovementPipeline
            items={items}
            stage={stage}
            evidence={evidence}
            lessons={lessons}
            view={selectedCandidate}
            busy={busy}
            lockdown={lockdown}
            onSelect={onSelectCandidate}
            actions={actions}
          />
        ) : null}

        {tab === "evidence" ? (
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
            <div className="xl:col-span-5">
              <div className="mb-3">
                <UntrustedNote what="Untrusted data. Evidence is captured from tools and agent output, which outside content can influence." />
              </div>
              {evidence.length === 0 ? (
                <EmptyState title="No evidence bundles">Failure paths persist scrubbed, hash-bound evidence under verify/evidence.</EmptyState>
              ) : (
                <ul className="vp-scroll max-h-[420px] space-y-2 overflow-y-auto">
                  {evidence.map((row) => (
                    <li key={row.record.evidenceId}>
                      <button
                        type="button"
                        data-evidence-id={row.record.evidenceId}
                        onClick={() => onSelectEvidence(row.record.evidenceId)}
                        className="flex w-full cursor-pointer flex-col gap-1 rounded-xl border border-vp-border/70 bg-vp-void/30 px-3 py-2 text-left"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <IntegrityBadge ok={row.integrity.ok} />
                          <span className="text-xs text-vp-muted">
                            {row.record.failureClass ?? "unclassified"} · {row.record.source}
                          </span>
                        </div>
                        <span className="text-sm text-vp-text [overflow-wrap:anywhere]">
                          {row.record.summary}
                        </span>
                        <span className="font-mono text-xs text-vp-muted">
                          {row.record.evidenceId}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="xl:col-span-7">
              {selectedEvidence ? (
                <div className="space-y-3 rounded-xl border border-vp-border/70 bg-vp-void/30 p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs">{selectedEvidence.record.evidenceId}</span>
                    <IntegrityBadge ok={selectedEvidence.integrity.ok} />
                  </div>
                  <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                    <div>
                      <dt className="text-vp-muted">evidenceSha256</dt>
                      <dd className="break-all font-mono text-xs">
                        {selectedEvidence.record.evidenceSha256}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-vp-muted">Failure class</dt>
                      <dd>{selectedEvidence.record.failureClass ?? "unclassified"}</dd>
                    </div>
                    <div>
                      <dt className="text-vp-muted">Source</dt>
                      <dd>{selectedEvidence.record.source}</dd>
                    </div>
                    <div>
                      <dt className="text-vp-muted">Session</dt>
                      <dd className="font-mono">{selectedEvidence.record.sessionId}</dd>
                    </div>
                  </dl>
                  <p className="text-sm text-vp-text">{selectedEvidence.record.summary}</p>
                </div>
              ) : (
                <EmptyState title="Select an evidence bundle">Inspect the scrubbed summary, failure class, and bound SHA-256.</EmptyState>
              )}
            </div>
          </div>
        ) : null}

        {tab === "lessons" ? (
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
            <div className="xl:col-span-5">
              <div className="mb-3">
                <UntrustedNote what="Suggest-only lessons. They are drawn from evidence and never applied on their own." />
              </div>
              {lessons.length === 0 ? (
                <EmptyState title="No lessons yet">Lessons require at least one verified evidenceSha256 and stay suggest-only.</EmptyState>
              ) : (
                <ul className="vp-scroll max-h-[420px] space-y-2 overflow-y-auto">
                  {lessons.map((lesson) => (
                    <li key={lesson.lessonId}>
                      <button
                        type="button"
                        data-lesson-id={lesson.lessonId}
                        onClick={() => onSelectLesson(lesson.lessonId)}
                        className="flex w-full cursor-pointer flex-col gap-1 rounded-xl border border-vp-border/70 bg-vp-void/30 px-3 py-2 text-left"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-medium">{lesson.title}</span>
                          <StatusBadge status={lesson.status} />
                        </div>
                        <span className="font-mono text-xs text-vp-muted">
                          {lesson.lessonId} · {shortHash(lesson.evidenceRefs[0]?.evidenceSha256)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="xl:col-span-7">
              {selectedLesson ? (
                <div className="space-y-3 rounded-xl border border-vp-border/70 bg-vp-void/30 p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold">{selectedLesson.title}</span>
                    <StatusBadge status={selectedLesson.status} />
                  </div>
                  <p className="text-xs text-vp-muted">{selectedLesson.pattern}</p>
                  <p className="text-sm text-vp-text">{selectedLesson.guidance}</p>
                  <div>
                    <div className="text-xs text-vp-muted">Bound evidenceSha256</div>
                    <ul className="mt-1 space-y-1">
                      {selectedLesson.evidenceRefs.map((ref) => (
                        <li key={ref.evidenceId} className="break-all font-mono text-xs">
                          {ref.evidenceId} · {ref.evidenceSha256}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              ) : (
                <EmptyState title="Select a lesson">Inspect the suggest-only guidance and its bound evidence hashes.</EmptyState>
              )}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
