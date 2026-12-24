export function Skeleton({ label = "Loading", rows = 3 }: { label?: string; rows?: number }) {
  const length = Number.isFinite(rows) ? Math.max(1, Math.min(12, rows)) : 3;
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={label}
      className="vp-skeleton vp-panel space-y-3 rounded-[var(--vp-card-radius)] p-5"
    >
      {Array.from({ length }, (_, index) => (
        <div key={index} className="vp-pulse h-10 last:w-2/3 rounded-md bg-vp-fill" />
      ))}
    </div>
  );
}
