import type { IntegrityLockdownShape } from "../types.js";
import type { ImprovePromotionRecord } from "../improveUi.js";

export function ImproveBanner({
  lockdown,
  promotions,
  onRollback,
}: {
  lockdown: IntegrityLockdownShape;
  promotions: ImprovePromotionRecord[];
  onRollback: (promotionId: string) => void;
}) {
  const shadow = promotions.filter((item) => item.status === "shadow");
  if (!lockdown.active && shadow.length === 0) return null;

  return (
    <div className="space-y-2">
      {lockdown.active ? (
        <div
          role="status"
          data-improve-lockdown="active"
          className="rounded-xl border border-vp-block/50 bg-vp-block/10 px-4 py-3"
        >
          <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-vp-block">
            Integrity lockdown blocks probes and promotions
          </p>
          <p className="mt-1 text-xs text-vp-muted">
            {lockdown.reason || "Audit or validated-source integrity verification failed."}{" "}
            Read-only evidence, lessons, and promotion inspection remain available.
          </p>
        </div>
      ) : null}
      {shadow.map((item) => (
        <div
          key={item.promotionId}
          data-improve-shadow={item.promotionId}
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-vp-warn/40 bg-vp-warn/10 px-4 py-3"
        >
          <div>
            <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-vp-warn">
              Shadow / canary active
            </p>
            <p className="mt-1 text-xs text-vp-muted">
              {item.promotionId} · {item.targetPath} · {item.shadow.successCount}/
              {item.shadow.requiredRuns} clean shadow runs
            </p>
          </div>
          <button
            type="button"
            onClick={() => onRollback(item.promotionId)}
            className="vp-button-ghost cursor-pointer rounded-lg px-3 py-1.5 text-[10px] font-medium text-vp-block"
          >
            Rollback
          </button>
        </div>
      ))}
    </div>
  );
}
