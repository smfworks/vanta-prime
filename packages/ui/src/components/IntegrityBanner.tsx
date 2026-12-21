import type { IntegrityLockdownShape } from "../types.js";

export function IntegrityBanner({ lockdown }: { lockdown: IntegrityLockdownShape }) {
  if (!lockdown.active) return null;
  return (
    <div
      role="alert"
      className="border-b-4 border-vp-block bg-vp-block px-4 py-3 text-vp-void shadow-[0_0_32px_rgba(255,51,102,0.45)]"
    >
      <div className="mx-auto flex max-w-[1640px] flex-col gap-1 sm:px-2">
        <p className="font-mono text-sm font-black uppercase tracking-[0.22em]">
          INTEGRITY LOCKDOWN
        </p>
        <p className="text-sm font-semibold">
          {lockdown.reason || "Audit or validated-source integrity verification failed."}
        </p>
        <p className="font-mono text-[11px] uppercase tracking-[0.12em]">
          {lockdown.detectedAt
            ? `Detected ${lockdown.detectedAt}`
            : "Detection time unavailable"}
          {typeof lockdown.auditBrokenAtId === "number"
            ? ` · Broken audit id ${lockdown.auditBrokenAtId}`
            : ""}
          {lockdown.badSourceIds && lockdown.badSourceIds.length > 0
            ? ` · Bad source ids ${lockdown.badSourceIds.join(", ")}`
            : ""}
        </p>
      </div>
    </div>
  );
}
