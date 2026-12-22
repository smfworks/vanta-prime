export function Skeleton({ label = "Loading", rows = 3 }: { label?: string; rows?: number }) {
  return (
    <div role="status" aria-label={label} className="vp-panel space-y-3 rounded-[10px] p-5">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="vp-pulse h-10 rounded-md bg-vp-elevated" />
      ))}
    </div>
  );
}
