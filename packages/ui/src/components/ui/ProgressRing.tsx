export function ProgressRing({ label, value }: { label: string; value?: number }) {
  const percent = value === undefined ? undefined : Math.min(100, Math.max(0, value));
  return (
    <svg role="progressbar" aria-label={label} aria-valuenow={percent}
      viewBox="0 0 24 24" fill="none" strokeWidth="3" className="size-5 shrink-0">
      <circle cx="12" cy="12" r="10" stroke="var(--vp-border)" />
      <circle cx="12" cy="12" r="10" stroke="var(--vp-accent)" pathLength="100"
        transform="rotate(-90 12 12)" strokeDasharray={`${percent ?? 30} 100`}
        className={percent === undefined ? "origin-center motion-safe:animate-spin" : ""} />
    </svg>
  );
}
