import { useEffect, useState, type FormEvent } from "react";
import { IconBolt } from "./icons.js";
import { SectionTitle } from "./primitives.js";

export interface PersistentRunShape {
  runId: string;
  sessionId: string;
  state: string;
  pauseReason?: string;
  blockReason?: string;
  budgetReason?: string;
  stopReason?: string;
  profile: "local" | "frontier";
  budget: {
    maxRounds: number;
    maxWallClockMs: number;
    maxTotalTokens: number | null;
  };
  usage: {
    roundsCompleted: number;
    activeMs: number;
    totalTokens: number;
  };
  contract: {
    outcome: string;
    verification: string;
    constraints: string;
    boundaries: string;
    stopWhen: string;
  };
  gates: Array<{ id: string; command: string }>;
  gateResults: Array<{ gateId: string; status: string; outputExcerpt: string }>;
  ledger: { entries: unknown[] };
  waitingUntil?: string | null;
  waitReason?: string | null;
  concurrencySlots?: number;
  specialistCount?: number;
  recentSpecialists?: Array<{ role: string; status: string; summary: string }>;
  compactionCount?: number;
  taskLedger?: {
    planSummary: string;
    steps: Array<{
      id: string;
      title: string;
      status: string;
      note?: string;
      evidence: Array<{
        kind: string;
        ref: string;
        sha256?: string;
        note?: string;
      }>;
    }>;
  };
  checkpoints?: Array<{
    round: number;
    snapshotId: string;
    createdAt: string;
    filesCaptured: number;
    label: string;
  }>;
}

export function PersistentRunCard({
  run,
  online,
  outcome,
  verification,
  constraints,
  boundaries,
  stopWhen,
  profile,
  gateCommand,
  allowUnverified,
  onOutcome,
  onVerification,
  onConstraints,
  onBoundaries,
  onStopWhen,
  onProfile,
  onGateCommand,
  onAllowUnverified,
  onStart,
  onPause,
  onResume,
  onStop,
  onRollback,
}: {
  run: PersistentRunShape | null;
  online: boolean;
  outcome: string;
  verification: string;
  constraints: string;
  boundaries: string;
  stopWhen: string;
  profile: "local" | "frontier";
  gateCommand: string;
  allowUnverified: boolean;
  onOutcome: (value: string) => void;
  onVerification: (value: string) => void;
  onConstraints: (value: string) => void;
  onBoundaries: (value: string) => void;
  onStopWhen: (value: string) => void;
  onProfile: (value: "local" | "frontier") => void;
  onGateCommand: (value: string) => void;
  onAllowUnverified: (value: boolean) => void;
  onStart: (event: FormEvent) => void;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
  onRollback?: (round: number) => void;
}) {
  const reason =
    run?.pauseReason ?? run?.blockReason ?? run?.budgetReason ?? run?.stopReason ?? "";
  const roundsPct = run
    ? Math.min(100, Math.round((run.usage.roundsCompleted / run.budget.maxRounds) * 100))
    : 0;
  const wallPct = run
    ? Math.min(100, Math.round((run.usage.activeMs / run.budget.maxWallClockMs) * 100))
    : 0;
  const tokenCap = run?.budget.maxTotalTokens ?? 0;
  const tokenPct =
    run && tokenCap > 0
      ? Math.min(100, Math.round((run.usage.totalTokens / tokenCap) * 100))
      : 0;
  const waitingUntil = run?.waitingUntil ?? null;
  const [waitRemainingMs, setWaitRemainingMs] = useState(0);

  useEffect(() => {
    if (!waitingUntil) {
      setWaitRemainingMs(0);
      return;
    }
    const tick = (): void => {
      setWaitRemainingMs(Math.max(0, Date.parse(waitingUntil) - Date.now()));
    };
    tick();
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [waitingUntil]);

  const recentSpecialist = run?.recentSpecialists?.at(-1);

  return (
    <section id="persistent" className="vp-panel overflow-hidden rounded-2xl">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vp-border/70 px-5 py-4">
        <SectionTitle
          icon={<IconBolt />}
          kicker="Long-running work"
          title="Persistent Run"
          meta={run ? run.runId : "idle"}
        />
        {run ? (
          <span className="rounded-full border border-vp-electric/30 bg-vp-electric/10 px-2 py-1 font-mono text-[10px] uppercase tracking-wider text-vp-electric">
            {run.state}
          </span>
        ) : null}
      </div>
      <div className="space-y-4 p-5">
        {run ? (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-3 font-mono text-[11px] text-vp-muted">
              <span>profile {run.profile}</span>
              {reason ? <span>reason {reason}</span> : null}
              <span>ledger {run.ledger.entries.length}</span>
              <span>slots {run.concurrencySlots ?? 1}</span>
              {(run.compactionCount ?? 0) > 0 ? (
                <span className="rounded-full border border-vp-electric/30 bg-vp-electric/10 px-2 py-0.5 text-vp-electric">
                  compacted {run.compactionCount}
                </span>
              ) : null}
            </div>
            {waitingUntil ? (
              <div className="rounded-xl border border-vp-electric/30 bg-vp-electric/10 p-3 text-xs text-vp-electric">
                Waiting {Math.ceil(waitRemainingMs / 1000)}s
                {run.waitReason ? ` — ${run.waitReason}` : ""}
              </div>
            ) : null}
            {(run.specialistCount ?? 0) > 0 ? (
              <div className="rounded-xl border border-vp-border/70 bg-vp-void/30 p-3 text-xs text-vp-muted">
                <div className="font-semibold text-vp-text">
                  Specialists {run.specialistCount} · {run.concurrencySlots ?? 1} slot
                  {(run.concurrencySlots ?? 1) === 1 ? "" : "s"}
                </div>
                {recentSpecialist ? (
                  <p>
                    {recentSpecialist.role} {recentSpecialist.status}: {recentSpecialist.summary}
                  </p>
                ) : null}
              </div>
            ) : null}
            <Meter label="Rounds" value={`${run.usage.roundsCompleted}/${run.budget.maxRounds}`} pct={roundsPct} />
            <Meter
              label="Active wall clock"
              value={`${Math.round(run.usage.activeMs / 1000)}s`}
              pct={wallPct}
            />
            <Meter
              label="Tokens"
              value={
                run.budget.maxTotalTokens === null
                  ? String(run.usage.totalTokens)
                  : `${run.usage.totalTokens}/${run.budget.maxTotalTokens}`
              }
              pct={tokenPct}
            />
            <div className="rounded-xl border border-vp-border/70 bg-vp-void/30 p-3 text-xs text-vp-muted">
              <div className="font-semibold text-vp-text">Completion contract</div>
              <p>Outcome: {run.contract.outcome}</p>
              <p>Verification: {run.contract.verification}</p>
              <p>Constraints: {run.contract.constraints}</p>
              <p>Boundaries: {run.contract.boundaries}</p>
              <p>Stop when: {run.contract.stopWhen}</p>
            </div>
            {run.gateResults.length > 0 ? (
              <ul className="space-y-1 text-xs text-vp-muted">
                {run.gateResults.map((gate, index) => (
                  <li key={`${gate.gateId}-${index}`}>
                    Gate {gate.gateId}: {gate.status}
                  </li>
                ))}
              </ul>
            ) : null}
            {run.taskLedger && (run.taskLedger.planSummary || run.taskLedger.steps.length > 0) ? (
              <div className="rounded-xl border border-vp-border/70 bg-vp-void/30 p-3 text-xs text-vp-muted">
                <div className="font-semibold text-vp-text">Task ledger</div>
                {run.taskLedger.planSummary ? <p>{run.taskLedger.planSummary}</p> : null}
                <ul className="mt-2 space-y-2">
                  {run.taskLedger.steps.map((step) => (
                    <li key={step.id} className="rounded-lg border border-vp-border/50 p-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-vp-text">{step.title}</span>
                        <span className="rounded-full border border-vp-electric/30 bg-vp-electric/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-vp-electric">
                          {step.status}
                        </span>
                      </div>
                      {step.note ? <p className="mt-1">{step.note}</p> : null}
                      {step.evidence.length > 0 ? (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {step.evidence.map((link, index) => (
                            <span
                              key={`${step.id}-${link.kind}-${link.ref}-${index}`}
                              className="rounded-full border border-vp-border px-2 py-0.5 font-mono text-[10px] text-vp-muted"
                              title={link.note ?? link.sha256 ?? link.ref}
                            >
                              {link.kind}:{link.ref}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {(run.checkpoints ?? []).length > 0 ? (
              <div className="rounded-xl border border-vp-border/70 bg-vp-void/30 p-3 text-xs text-vp-muted">
                <div className="font-semibold text-vp-text">Checkpoints</div>
                <ul className="mt-2 space-y-2">
                  {(run.checkpoints ?? []).map((checkpoint) => (
                    <li
                      key={`${checkpoint.round}-${checkpoint.snapshotId}`}
                      className="flex flex-wrap items-center justify-between gap-2"
                    >
                      <span>
                        Round {checkpoint.round} · {checkpoint.snapshotId} · {checkpoint.createdAt}
                      </span>
                      <button
                        type="button"
                        className="rounded-lg border border-vp-border px-2 py-1 text-[11px]"
                        onClick={() => onRollback?.(checkpoint.round)}
                        disabled={!online}
                      >
                        Rollback
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="rounded-lg border border-vp-border px-3 py-1.5 text-xs"
                onClick={onPause}
                disabled={!online || run.state !== "active"}
              >
                Pause persistent run
              </button>
              <button
                type="button"
                className="rounded-lg border border-vp-border px-3 py-1.5 text-xs"
                onClick={onResume}
                disabled={!online || (run.state !== "paused" && run.state !== "blocked")}
              >
                Resume persistent run
              </button>
              <button
                type="button"
                className="rounded-lg border border-vp-border px-3 py-1.5 text-xs"
                onClick={onStop}
                disabled={!online || ["completed", "stopped", "failed", "budget_exceeded"].includes(run.state)}
              >
                Stop persistent run
              </button>
            </div>
          </div>
        ) : (
          <p className="text-sm text-vp-muted">
            Start a human-supervised persistent run for this session.
          </p>
        )}

        <form className="grid gap-2 sm:grid-cols-2" onSubmit={onStart}>
          <input className="vp-control w-full rounded-lg px-3 py-2 text-xs" placeholder="Outcome" value={outcome} onChange={(e) => onOutcome(e.target.value)} />
          <input className="vp-control w-full rounded-lg px-3 py-2 text-xs" placeholder="Verification" value={verification} onChange={(e) => onVerification(e.target.value)} />
          <input className="vp-control w-full rounded-lg px-3 py-2 text-xs" placeholder="Constraints" value={constraints} onChange={(e) => onConstraints(e.target.value)} />
          <input className="vp-control w-full rounded-lg px-3 py-2 text-xs" placeholder="Boundaries" value={boundaries} onChange={(e) => onBoundaries(e.target.value)} />
          <input className="vp-control w-full rounded-lg px-3 py-2 text-xs sm:col-span-2" placeholder="Stop when" value={stopWhen} onChange={(e) => onStopWhen(e.target.value)} />
          <select
            className="vp-control w-full rounded-lg px-3 py-2 text-xs"
            value={profile}
            onChange={(e) => onProfile(e.target.value === "frontier" ? "frontier" : "local")}
          >
            <option value="local">local</option>
            <option value="frontier">frontier</option>
          </select>
          <input
            className="vp-control w-full rounded-lg px-3 py-2 text-xs"
            placeholder="Optional gate command"
            value={gateCommand}
            onChange={(e) => onGateCommand(e.target.value)}
          />
          <label className="flex items-center gap-2 text-xs text-vp-muted sm:col-span-2">
            <input
              type="checkbox"
              checked={allowUnverified}
              onChange={(e) => onAllowUnverified(e.target.checked)}
            />
            Allow unverified completion
          </label>
          <button
            type="submit"
            className="rounded-lg border border-vp-electric/40 bg-vp-electric/10 px-3 py-2 text-xs text-vp-electric sm:col-span-2"
            disabled={!online}
          >
            Start persistent run
          </button>
        </form>
      </div>
    </section>
  );
}

function Meter({ label, value, pct }: { label: string; value: string; pct: number }) {
  return (
    <div>
      <div className="mb-1 flex justify-between font-mono text-[10px] uppercase tracking-wider text-vp-muted">
        <span>{label}</span>
        <span>{value}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-vp-void">
        <div className="h-full bg-vp-electric" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
