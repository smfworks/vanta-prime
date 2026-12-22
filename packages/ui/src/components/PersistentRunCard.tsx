import { useEffect, useState, type FormEvent } from "react";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Select,
  TextField,
  Timestamp,
  type Tone,
} from "./primitives.js";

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

const STATE_TONES: Record<string, Tone> = {
  active: "active",
  waiting: "active",
  completed: "success",
  paused: "attention",
  blocked: "danger",
  failed: "danger",
  budget_exceeded: "danger",
};

export function isRunFinished(run: PersistentRunShape): boolean {
  return ["completed", "stopped", "failed", "budget_exceeded"].includes(run.state);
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
  const reason = run?.pauseReason ?? run?.blockReason ?? run?.budgetReason ?? run?.stopReason ?? "";
  const roundsPct = run
    ? Math.min(100, Math.round((run.usage.roundsCompleted / run.budget.maxRounds) * 100))
    : 0;
  const wallPct = run
    ? Math.min(100, Math.round((run.usage.activeMs / run.budget.maxWallClockMs) * 100))
    : 0;
  const tokenCap = run?.budget.maxTotalTokens ?? 0;
  const tokenPct =
    run && tokenCap > 0 ? Math.min(100, Math.round((run.usage.totalTokens / tokenCap) * 100)) : 0;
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
    <Card
      id="persistent"
      title="Persistent run"
      description="Work that continues over many rounds until its finish line is met. You can pause or stop it at any time."
      actions={
        run ? (
          <Badge tone={STATE_TONES[run.state] ?? "neutral"}>{run.state.replaceAll("_", " ")}</Badge>
        ) : null
      }
    >
      <div className="space-y-4">
        {run ? (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-3 font-mono text-xs text-vp-muted">
              <span>profile {run.profile}</span>
              {reason ? <span>reason {reason}</span> : null}
              <span>ledger {run.ledger.entries.length}</span>
              <span>slots {run.concurrencySlots ?? 1}</span>
              {(run.compactionCount ?? 0) > 0 ? (
                <span className="rounded-full border border-vp-electric/40 bg-vp-electric/10 px-2 py-0.5 text-vp-electric">
                  compacted {run.compactionCount}
                </span>
              ) : null}
            </div>
            {waitingUntil ? (
              <div className="rounded-[10px] border border-vp-electric/40 bg-vp-electric/10 p-3 text-xs text-vp-electric">
                Waiting {Math.ceil(waitRemainingMs / 1000)}s
                {run.waitReason ? ` — ${run.waitReason}` : ""}
              </div>
            ) : null}
            {(run.specialistCount ?? 0) > 0 ? (
              <div className="rounded-[10px] border border-vp-border p-3 text-xs text-vp-muted">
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
            <Meter
              label="Rounds"
              value={`${run.usage.roundsCompleted}/${run.budget.maxRounds}`}
              pct={roundsPct}
            />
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
            <div className="rounded-[10px] border border-vp-border p-3 text-xs text-vp-muted">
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
              <div className="rounded-[10px] border border-vp-border p-3 text-xs text-vp-muted">
                <div className="font-semibold text-vp-text">Task ledger</div>
                {run.taskLedger.planSummary ? <p>{run.taskLedger.planSummary}</p> : null}
                <ul className="mt-2 space-y-2">
                  {run.taskLedger.steps.map((step) => (
                    <li key={step.id} className="rounded-md border border-vp-border p-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-vp-text">{step.title}</span>
                        <Badge
                          tone={
                            step.status === "done" || step.status === "completed"
                              ? "success"
                              : "neutral"
                          }
                        >
                          {step.status}
                        </Badge>
                      </div>
                      {step.note ? <p className="mt-1">{step.note}</p> : null}
                      {step.evidence.length > 0 ? (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {step.evidence.map((link, index) => (
                            <span
                              key={`${step.id}-${link.kind}-${link.ref}-${index}`}
                              className="rounded-full border border-vp-border px-2 py-0.5 font-mono text-xs text-vp-muted"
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
              <div className="rounded-[10px] border border-vp-border p-3 text-xs text-vp-muted">
                <div className="font-semibold text-vp-text">Checkpoints</div>
                <ul className="mt-2 space-y-2">
                  {(run.checkpoints ?? []).map((checkpoint) => (
                    <li
                      key={`${checkpoint.round}-${checkpoint.snapshotId}`}
                      className="flex flex-wrap items-center justify-between gap-2"
                    >
                      <span>
                        Round {checkpoint.round} · {checkpoint.snapshotId} ·{" "}
                        <Timestamp value={checkpoint.createdAt} />
                      </span>
                      <Button
                        size="sm"
                        onClick={() => onRollback?.(checkpoint.round)}
                        disabled={!online}
                      >
                        Restore
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button onClick={onPause} disabled={!online || run.state !== "active"}>
                Pause persistent run
              </Button>
              <Button
                onClick={onResume}
                disabled={!online || (run.state !== "paused" && run.state !== "blocked")}
              >
                Resume persistent run
              </Button>
              <Button variant="danger" onClick={onStop} disabled={!online || isRunFinished(run)}>
                Stop persistent run
              </Button>
            </div>
          </div>
        ) : (
          <EmptyState title="No persistent run in this chat">
            Describe the result you want below, and how to tell that it is done.
          </EmptyState>
        )}

        <form className="space-y-4 border-t border-vp-border pt-5" onSubmit={onStart}>
          <h3 className="text-sm font-semibold">Start a new run</h3>
          <div className="grid items-start gap-4 sm:grid-cols-2">
            <TextField
              label="Outcome"
              hint="The result you want."
              value={outcome}
              onChange={onOutcome}
            />
            <TextField
              label="Verification"
              hint="How to tell it is done."
              value={verification}
              onChange={onVerification}
            />
            <TextField
              label="Constraints"
              hint="Rules to follow."
              value={constraints}
              onChange={onConstraints}
            />
            <TextField
              label="Boundaries"
              hint="What it must not touch."
              value={boundaries}
              onChange={onBoundaries}
            />
            <TextField
              label="Stop when"
              hint="When to give up or ask you."
              value={stopWhen}
              onChange={onStopWhen}
            />
            <TextField
              label="Check command (optional)"
              hint="Must succeed before the run counts as done."
              mono
              value={gateCommand}
              onChange={onGateCommand}
            />
            <Select
              label="Budget"
              value={profile}
              options={[
                { value: "local", label: "Local model limits" },
                { value: "frontier", label: "Hosted model limits" },
              ]}
              onChange={(value) => onProfile(value === "frontier" ? "frontier" : "local")}
            />
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={allowUnverified}
              onChange={(e) => onAllowUnverified(e.target.checked)}
              className="accent-vp-electric"
            />
            Allow it to finish without passing a check
          </label>
          <Button type="submit" variant="primary" disabled={!online}>
            Start persistent run
          </Button>
        </form>
      </div>
    </Card>
  );
}

function Meter({ label, value, pct }: { label: string; value: string; pct: number }) {
  return (
    <div>
      <div className="mb-1 flex justify-between text-xs text-vp-muted">
        <span>{label}</span>
        <span>{value}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-vp-fill">
        <div className="h-full bg-vp-electric" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
