import { useState, type ReactNode } from "react";
import type { ImprovePromotionRecord } from "../../improveUi.js";
import {
  LOCKDOWN_BLOCKED,
  auditChainHealthy,
  describeFailures,
  readyToRestart,
  restoreBlockedReason,
  sourcesHealthy,
} from "../../recoveryUi.js";
import type { IntegrityLockdownShape, IntegrityStatusShape, SnapshotShape } from "../../types.js";
import { Badge, Button, Timestamp } from "../primitives.js";
import { snapshotReason } from "./confirmations.js";
import { Drawer } from "./Drawer.js";

const RECENT = 5;

export interface RecoveryProps {
  lockdown: IntegrityLockdownShape;
  status: IntegrityStatusShape | null;
  snapshots: readonly SnapshotShape[];
  promotions: readonly ImprovePromotionRecord[];
  onRecheck: () => Promise<void>;
  onRestore: (snapshotId: string) => void;
  onRollback: (promotionId: string) => void;
}

function Step({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-base font-semibold">{title}</h3>
      {children}
    </section>
  );
}

function CheckBadge({ name, healthy }: { name: string; healthy: boolean | null }) {
  return (
    <Badge tone={healthy === null ? "neutral" : healthy ? "success" : "danger"}>
      {name}: {healthy === null ? "not reported" : healthy ? "passes" : "fails"}
    </Badge>
  );
}

/** Explains a lockdown and offers only the steps that the gateway accepts during one. */
export function RecoveryGuide({
  lockdown,
  status,
  snapshots,
  promotions,
  onRecheck,
  onRestore,
  onRollback,
  onClose,
}: RecoveryProps & { onClose: () => void }) {
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState("");
  const failures = describeFailures(lockdown, status);
  const blocked = restoreBlockedReason(lockdown, status);
  const live = promotions.filter(
    (item) => item.status === "shadow" || item.status === "promoted"
  );
  const auditOk = auditChainHealthy(lockdown, status);
  const sourcesOk = sourcesHealthy(lockdown, status);
  const ready = readyToRestart(lockdown, status);

  async function recheck(): Promise<void> {
    setChecking(true);
    await onRecheck();
    setCheckedAt(new Date().toISOString());
    setChecking(false);
  }

  return (
    <Drawer title="Recover from the lockdown" onClose={onClose}>
      <div data-recovery-guide className="space-y-6">
        <Step title="What failed">
          {failures.length > 0 ? (
            <ul className="list-disc space-y-1 pl-5">
              {failures.map((failure) => (
                <li key={failure}>{failure}</li>
              ))}
            </ul>
          ) : (
            <p>{lockdown.reason || "An integrity check failed."}</p>
          )}
          {lockdown.detectedAt ? (
            <p className="text-vp-muted">
              Found <Timestamp value={lockdown.detectedAt} />.
            </p>
          ) : null}
        </Step>

        <Step title="What is blocked">
          <ul className="list-disc space-y-1 pl-5">
            {LOCKDOWN_BLOCKED.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <p className="text-vp-muted">
            You can still read conversations, the audit log, evidence and traces.
          </p>
        </Step>

        <Step title="Check again">
          <div className="flex flex-wrap gap-2">
            <CheckBadge name="Audit log" healthy={auditOk} />
            <CheckBadge name="Sources" healthy={sourcesOk} />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="primary" disabled={checking} onClick={() => void recheck()}>
              {checking ? "Checking…" : "Re-check integrity"}
            </Button>
            <span role="status" className="text-vp-muted">
              {checkedAt ? (
                <>
                  Checked <Timestamp value={checkedAt} />.
                </>
              ) : null}
            </span>
          </div>
        </Step>

        <Step title="Repair and restart">
          {ready ? (
            <p data-recovery-ready>
              Both checks pass now. Restart the gateway to end the lockdown.
            </p>
          ) : (
            <ol className="list-decimal space-y-1 pl-5">
              <li>Stop the gateway and keep a copy of the workspace, so you can investigate.</li>
              {auditOk === false ? (
                <li>
                  Put back the audit database (<code className="font-mono text-xs">vanta.db</code>)
                  with its <code className="font-mono text-xs">.anchor.json</code> and{" "}
                  <code className="font-mono text-xs">.checkpoint.json</code> files, all from the
                  same backup.
                </li>
              ) : null}
              {sourcesOk === false ? (
                <li>
                  Put back the source database (
                  <code className="font-mono text-xs">sources.db</code>) from a backup.
                </li>
              ) : null}
              <li>Start the gateway. The lockdown ends only if every check passes at startup.</li>
            </ol>
          )}
        </Step>

        <Step title="Undo recent changes">
          <p className="text-vp-muted">
            Use this if a recent file change looks wrong. It does not end the lockdown.
          </p>
          {blocked ? (
            <p
              data-recovery-restore="blocked"
              className="rounded-[10px] border border-vp-border px-4 py-3"
            >
              Not available yet. {blocked}
            </p>
          ) : (
            <div data-recovery-restore="available" className="space-y-4">
              {live.length === 0 && snapshots.length === 0 ? (
                <p>There are no snapshots or live improvements to undo.</p>
              ) : null}
              {live.length > 0 ? (
                <div>
                  <h4 className="mb-2 font-medium">Live improvements</h4>
                  <ul className="space-y-2">
                    {live.map((item) => (
                      <UndoRow
                        key={item.promotionId}
                        title={item.targetPath}
                        detail={item.status === "shadow" ? "In shadow" : "Active"}
                        action="Roll back"
                        onAction={() => onRollback(item.promotionId)}
                      />
                    ))}
                  </ul>
                </div>
              ) : null}
              {snapshots.length > 0 ? (
                <div>
                  <h4 className="mb-2 font-medium">Latest snapshots</h4>
                  <ul className="space-y-2">
                    {snapshots.slice(0, RECENT).map((item) => (
                      <UndoRow
                        key={item.id}
                        title={item.path}
                        detail={
                          <>
                            {snapshotReason(item)}, <Timestamp value={item.createdAt} />
                          </>
                        }
                        action="Restore"
                        onAction={() => onRestore(item.id)}
                      />
                    ))}
                  </ul>
                  {snapshots.length > RECENT ? (
                    <a
                      href="#/activity/snapshots"
                      onClick={onClose}
                      className="mt-2 inline-block text-vp-electric underline"
                    >
                      See all {snapshots.length} snapshots
                    </a>
                  ) : null}
                </div>
              ) : null}
            </div>
          )}
        </Step>
      </div>
    </Drawer>
  );
}

function UndoRow({
  title,
  detail,
  action,
  onAction,
}: {
  title: string;
  detail: ReactNode;
  action: string;
  onAction: () => void;
}) {
  return (
    <li className="flex items-center justify-between gap-3 rounded-[10px] border border-vp-border px-3 py-2">
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <p className="font-medium">{title}</p>
        <p className="text-xs text-vp-muted">{detail}</p>
      </div>
      <Button size="sm" aria-label={`${action} ${title}`} onClick={onAction}>
        {action}
      </Button>
    </li>
  );
}
