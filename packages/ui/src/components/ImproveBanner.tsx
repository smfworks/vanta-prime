import type { ImprovePromotionRecord } from "../improveUi.js";

/** A one-line pointer to improvements that are live on trial. */
export function ImproveBanner({ promotions }: { promotions: ImprovePromotionRecord[] }) {
  const shadow = promotions.filter((item) => item.status === "shadow");
  if (shadow.length === 0) return null;
  return (
    <div
      role="status"
      data-improve-banner={shadow.length}
      className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-vp-border bg-vp-surface px-4 py-3 text-sm"
    >
      <p className="min-w-0 [overflow-wrap:anywhere]">
        <span className="font-semibold">
          {shadow.length === 1
            ? "1 improvement is on trial."
            : `${shadow.length} improvements are on trial.`}
        </span>{" "}
        <span className="text-vp-muted">{shadow.map((item) => item.targetPath).join(", ")}</span>
      </p>
      <a
        href="#/activity/improve"
        className="vp-button-ghost shrink-0 rounded-md px-2.5 py-1.5 text-xs font-medium"
      >
        Review improvements
      </a>
    </div>
  );
}
