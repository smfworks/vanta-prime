export function Skeleton({ label = "Loading", rows = 3 }: { label?: string; rows?: number }) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className="vp-skeleton vp-panel space-y-3 rounded-[var(--vp-card-radius)] p-5">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="vp-pulse h-10 last:w-2/3 rounded-md bg-vp-fill" />
      ))}
    </div>
  );
}
