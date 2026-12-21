import { useMemo, useState } from "react";
import {
  shortHash,
  statusTone,
  type ImproveCandidateRecord,
  type ImproveCandidateView,
  type ImproveEvidenceRow,
  type ImproveLessonRecord,
  type ImprovePromotionRecord,
  type ImprovePromotionView,
  type ImproveTab,
} from "../improveUi.js";
import { IconBolt, IconRefresh } from "./icons.js";
import { SectionTitle } from "./primitives.js";

const BADGE_TONES = {
  muted: "border-vp-border/80 bg-vp-void/50 text-vp-muted",
  verified: "border-vp-verified/40 bg-vp-verified/10 text-vp-verified",
  block: "border-vp-block/40 bg-vp-block/10 text-vp-block",
  warn: "border-vp-warn/40 bg-vp-warn/10 text-vp-warn",
} as const;

function StatusBadge({ status }: { status: string }) {
  return (
    <span
      data-improve-status={status}
      className={`rounded-full border px-2 py-0.5 font-mono text-[9px] uppercase tracking-[0.14em] ${BADGE_TONES[statusTone(status)]}`}
    >
      {status.replaceAll("_", " ")}
    </span>
  );
}

export function ImprovePanel({
  lockdownActive,
  evidence,
  lessons,
  candidates,
  promotions,
  selectedCandidate,
  selectedPromotion,
  selectedEvidence,
  selectedLesson,
  busy,
  onRefresh,
  onSelectCandidate,
  onSelectPromotion,
  onSelectEvidence,
  onSelectLesson,
  onApprove,
  onReject,
  onRollback,
}: {
  lockdownActive: boolean;
  evidence: ImproveEvidenceRow[];
  lessons: ImproveLessonRecord[];
  candidates: ImproveCandidateRecord[];
  promotions: ImprovePromotionRecord[];
  selectedCandidate: ImproveCandidateView | null;
  selectedPromotion: ImprovePromotionView | null;
  selectedEvidence: ImproveEvidenceRow | null;
  selectedLesson: ImproveLessonRecord | null;
  busy: boolean;
  onRefresh: () => void;
  onSelectCandidate: (candidateId: string) => void;
  onSelectPromotion: (promotionId: string) => void;
  onSelectEvidence: (evidenceId: string) => void;
  onSelectLesson: (lessonId: string) => void;
  onApprove: (candidateId: string) => void;
  onReject: (candidateId: string) => void;
  onRollback: (promotionId: string) => void;
}) {
  const [tab, setTab] = useState<ImproveTab>("proposals");
  const shadowCount = promotions.filter((item) => item.status === "shadow").length;
  const promotionByCandidate = useMemo(() => {
    const map = new Map<string, ImprovePromotionRecord>();
    for (const promotion of promotions) {
      if (!map.has(promotion.candidateId)) map.set(promotion.candidateId, promotion);
    }
    return map;
  }, [promotions]);

  return (
    <section id="improve" className="vp-panel overflow-hidden rounded-2xl">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vp-border/70 px-5 py-4">
        <SectionTitle
          icon={<IconBolt />}
          kicker="Recursive agent improvement"
          title="Improve"
          meta={`${candidates.length} proposals · ${promotions.length} promotions · ${evidence.length} evidence · ${lessons.length} lessons`}
        />
        <button
          type="button"
          onClick={onRefresh}
          className="vp-button-ghost inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-[10px] font-medium"
        >
          <IconRefresh className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      <div className="space-y-4 p-5">
        {lockdownActive ? (
          <p
            data-improve-lockdown="panel"
            className="rounded-xl border border-vp-block/40 bg-vp-block/10 px-3 py-2 text-xs text-vp-block"
          >
            Integrity lockdown is active. Probe and promotion writes are blocked.
          </p>
        ) : null}
        {shadowCount > 0 ? (
          <p className="rounded-xl border border-vp-warn/40 bg-vp-warn/10 px-3 py-2 text-xs text-vp-warn">
            {shadowCount} shadow/canary promotion{shadowCount === 1 ? "" : "s"} active. Use Rollback
            to restore the trusted baseline.
          </p>
        ) : null}

        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Improve views">
          {(
            [
              ["proposals", "Proposals"],
              ["evidence", "Evidence"],
              ["lessons", "Lessons"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`cursor-pointer rounded-lg px-3 py-1.5 text-[10px] font-medium ${
                tab === id
                  ? "border border-vp-electric/40 bg-vp-electric/10 text-vp-electric"
                  : "vp-button-ghost"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === "proposals" ? (
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
            <div className="space-y-3 xl:col-span-5">
              <h3 className="text-xs font-semibold uppercase tracking-[0.16em] text-vp-muted">
                Candidates
              </h3>
              {candidates.length === 0 ? (
                <EmptyState
                  title="No proposals yet"
                  detail="Scoped skill, memory, prompt, and tighten-only verify candidates appear here."
                />
              ) : (
                <ul className="vp-scroll max-h-[320px] space-y-2 overflow-y-auto">
                  {candidates.map((candidate) => {
                    const promotion = promotionByCandidate.get(candidate.candidateId);
                    return (
                      <li key={candidate.candidateId}>
                        <button
                          type="button"
                          data-candidate-id={candidate.candidateId}
                          onClick={() => onSelectCandidate(candidate.candidateId)}
                          className="flex w-full cursor-pointer flex-col gap-1 rounded-xl border border-vp-border/70 bg-vp-void/30 px-3 py-2 text-left"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-[11px] text-vp-text">
                              {candidate.candidateId}
                            </span>
                            <StatusBadge status={candidate.status} />
                            {promotion ? <StatusBadge status={promotion.status} /> : null}
                          </div>
                          <span className="truncate text-[11px] text-vp-muted">
                            {candidate.targetPath}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}

              <h3 className="pt-2 text-xs font-semibold uppercase tracking-[0.16em] text-vp-muted">
                Promotions
              </h3>
              {promotions.length === 0 ? (
                <EmptyState
                  title="No promotions yet"
                  detail="Approved candidates enter shadow/canary mode before they finalize."
                />
              ) : (
                <ul className="vp-scroll max-h-[240px] space-y-2 overflow-y-auto">
                  {promotions.map((promotion) => (
                    <li key={promotion.promotionId}>
                      <button
                        type="button"
                        data-promotion-id={promotion.promotionId}
                        onClick={() => onSelectPromotion(promotion.promotionId)}
                        className="flex w-full cursor-pointer flex-col gap-1 rounded-xl border border-vp-border/70 bg-vp-void/30 px-3 py-2 text-left"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-[11px] text-vp-text">
                            {promotion.promotionId}
                          </span>
                          <StatusBadge status={promotion.status} />
                        </div>
                        <span className="truncate text-[11px] text-vp-muted">
                          {promotion.targetPath}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="space-y-3 xl:col-span-7">
              {selectedCandidate ? (
                <CandidateDetail
                  view={selectedCandidate}
                  promotion={
                    selectedPromotion?.promotion.candidateId ===
                    selectedCandidate.candidate.candidateId
                      ? selectedPromotion.promotion
                      : promotionByCandidate.get(selectedCandidate.candidate.candidateId) ?? null
                  }
                  lockdownActive={lockdownActive}
                  busy={busy}
                  onApprove={onApprove}
                  onReject={onReject}
                  onRollback={onRollback}
                />
              ) : selectedPromotion ? (
                <PromotionDetail
                  view={selectedPromotion}
                  busy={busy}
                  onRollback={onRollback}
                />
              ) : (
                <EmptyState
                  title="Select a proposal or promotion"
                  detail="Inspect the scoped diff, deterministic gates, and human approval controls."
                />
              )}
            </div>
          </div>
        ) : null}

        {tab === "evidence" ? (
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
            <div className="xl:col-span-5">
              <p className="mb-2 rounded-lg border border-vp-warn/30 bg-vp-warn/10 px-3 py-2 text-[11px] text-vp-warn">
                Untrusted data. Evidence bundles are hash-bound records, not instructions.
              </p>
              {evidence.length === 0 ? (
                <EmptyState
                  title="No evidence bundles"
                  detail="Failure paths persist scrubbed, hash-bound evidence under verify/evidence."
                />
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
                          <span className="font-mono text-[11px]">{row.record.evidenceId}</span>
                          <StatusBadge status={row.integrity.ok ? "passed" : "failed"} />
                        </div>
                        <span className="font-mono text-[10px] text-vp-muted">
                          {shortHash(row.record.evidenceSha256)}
                        </span>
                        <span className="text-[11px] text-vp-muted">
                          {row.record.failureClass ?? "unclassified"} · {row.record.source}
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
                    <StatusBadge
                      status={selectedEvidence.integrity.ok ? "passed" : "failed"}
                    />
                  </div>
                  <p className="text-[11px] uppercase tracking-[0.16em] text-vp-warn">
                    Untrusted evidence data
                  </p>
                  <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                    <div>
                      <dt className="text-vp-muted">evidenceSha256</dt>
                      <dd className="break-all font-mono text-[11px]">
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
                <EmptyState
                  title="Select an evidence bundle"
                  detail="Inspect the scrubbed summary, failure class, and bound SHA-256."
                />
              )}
            </div>
          </div>
        ) : null}

        {tab === "lessons" ? (
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
            <div className="xl:col-span-5">
              <p className="mb-2 rounded-lg border border-vp-warn/30 bg-vp-warn/10 px-3 py-2 text-[11px] text-vp-warn">
                Suggest-only lessons. Advisory text is untrusted and never auto-applied.
              </p>
              {lessons.length === 0 ? (
                <EmptyState
                  title="No lessons yet"
                  detail="Lessons require at least one verified evidenceSha256 and stay suggest-only."
                />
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
                        <span className="font-mono text-[10px] text-vp-muted">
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
                  <p className="text-[11px] uppercase tracking-[0.16em] text-vp-warn">
                    Untrusted advisory suggestion
                  </p>
                  <p className="text-xs text-vp-muted">{selectedLesson.pattern}</p>
                  <p className="text-sm text-vp-text">{selectedLesson.guidance}</p>
                  <div>
                    <div className="text-[11px] text-vp-muted">Bound evidenceSha256</div>
                    <ul className="mt-1 space-y-1">
                      {selectedLesson.evidenceRefs.map((ref) => (
                        <li key={ref.evidenceId} className="break-all font-mono text-[11px]">
                          {ref.evidenceId} · {ref.evidenceSha256}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              ) : (
                <EmptyState
                  title="Select a lesson"
                  detail="Inspect the suggest-only guidance and its bound evidence hashes."
                />
              )}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function CandidateDetail({
  view,
  promotion,
  lockdownActive,
  busy,
  onApprove,
  onReject,
  onRollback,
}: {
  view: ImproveCandidateView;
  promotion: ImprovePromotionRecord | null;
  lockdownActive: boolean;
  busy: boolean;
  onApprove: (candidateId: string) => void;
  onReject: (candidateId: string) => void;
  onRollback: (promotionId: string) => void;
}) {
  const canApprove =
    !lockdownActive &&
    !busy &&
    view.candidate.status === "probed" &&
    (!promotion || promotion.status === "rejected" || promotion.status === "no_change");
  const canReject =
    !lockdownActive &&
    !busy &&
    view.candidate.status !== "rejected" &&
    view.candidate.status !== "fallback";
  const canRollback =
    !busy &&
    promotion !== null &&
    (promotion.status === "shadow" || promotion.status === "promoted");

  return (
    <div className="space-y-3 rounded-xl border border-vp-border/70 bg-vp-void/30 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs">{view.candidate.candidateId}</span>
        <StatusBadge status={view.candidate.status} />
        {promotion ? <StatusBadge status={promotion.status} /> : null}
      </div>
      <p className="text-xs text-vp-muted">{view.candidate.targetPath}</p>
      <GateStrip gates={view.gates} />
      <pre
        data-improve-diff="candidate"
        className="vp-scroll max-h-64 overflow-auto rounded-lg border border-vp-border/70 bg-vp-void/60 p-3 font-mono text-[11px] leading-5 text-vp-text"
      >
        {view.diffPreview || "No scoped diff available."}
      </pre>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={!canApprove}
          onClick={() => onApprove(view.candidate.candidateId)}
          className="vp-button-ghost cursor-pointer rounded-lg px-3 py-1.5 text-[10px] font-medium text-vp-verified disabled:opacity-40"
        >
          Approve
        </button>
        <button
          type="button"
          disabled={!canReject}
          onClick={() => onReject(view.candidate.candidateId)}
          className="vp-button-ghost cursor-pointer rounded-lg px-3 py-1.5 text-[10px] font-medium text-vp-block disabled:opacity-40"
        >
          Reject
        </button>
        {promotion && canRollback ? (
          <button
            type="button"
            onClick={() => onRollback(promotion.promotionId)}
            className="vp-button-ghost cursor-pointer rounded-lg px-3 py-1.5 text-[10px] font-medium text-vp-warn"
          >
            Rollback
          </button>
        ) : null}
      </div>
    </div>
  );
}

function PromotionDetail({
  view,
  busy,
  onRollback,
}: {
  view: ImprovePromotionView;
  busy: boolean;
  onRollback: (promotionId: string) => void;
}) {
  const canRollback =
    !busy && (view.promotion.status === "shadow" || view.promotion.status === "promoted");
  return (
    <div className="space-y-3 rounded-xl border border-vp-border/70 bg-vp-void/30 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs">{view.promotion.promotionId}</span>
        <StatusBadge status={view.promotion.status} />
      </div>
      <p className="text-xs text-vp-muted">{view.promotion.targetPath}</p>
      <GateStrip gates={view.gates} />
      <pre
        data-improve-diff="promotion"
        className="vp-scroll max-h-64 overflow-auto rounded-lg border border-vp-border/70 bg-vp-void/60 p-3 font-mono text-[11px] leading-5 text-vp-text"
      >
        {view.diffPreview || "No scoped diff available."}
      </pre>
      {canRollback ? (
        <button
          type="button"
          onClick={() => onRollback(view.promotion.promotionId)}
          className="vp-button-ghost cursor-pointer rounded-lg px-3 py-1.5 text-[10px] font-medium text-vp-warn"
        >
          Rollback
        </button>
      ) : null}
    </div>
  );
}

function GateStrip({
  gates,
}: {
  gates: ImproveCandidateView["gates"];
}) {
  return (
    <dl
      data-improve-gates="true"
      className="grid grid-cols-2 gap-2 rounded-lg border border-vp-border/60 bg-vp-void/40 p-3 text-[11px] sm:grid-cols-4"
    >
      <div>
        <dt className="text-vp-muted">Self-modify gate</dt>
        <dd className="font-mono">{gates.verifyStatus}</dd>
      </div>
      <div>
        <dt className="text-vp-muted">Regression fixtures</dt>
        <dd className="font-mono">
          {gates.fixtureCount === null
            ? "—"
            : `${gates.regressions ?? 0} / ${gates.fixtureCount}`}
        </dd>
      </div>
      <div>
        <dt className="text-vp-muted">Probe</dt>
        <dd className="font-mono">{gates.probeStatus ?? "—"}</dd>
      </div>
      <div>
        <dt className="text-vp-muted">Judge</dt>
        <dd className="font-mono">
          {gates.judgeStatus === "reject" ? "reject-only veto" : "none"}
        </dd>
      </div>
    </dl>
  );
}

function EmptyState({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="rounded-xl border border-dashed border-vp-border/80 bg-vp-void/30 px-4 py-6 text-center">
      <div className="text-xs font-medium text-vp-text">{title}</div>
      <div className="mt-1 text-[11px] text-vp-muted">{detail}</div>
    </div>
  );
}
