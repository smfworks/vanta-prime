import type { ReactNode } from "react";
export function ProgressSummary({
  children,
  steps,
  expanded = false,
}: {
  children?: ReactNode;
  steps?: string[];
  expanded?: boolean;
}) {
  if (!children && !steps?.length) return null;
  return (
    <details open={expanded} className="rounded-lg border border-vp-border p-2 text-sm">
      <summary className="cursor-pointer">Execution details {steps?.length}</summary>
      {children}
      {steps?.map((step, i) => (
        <details key={i}>
          <summary>{step.slice(0, 100)}</summary>
          <pre className="whitespace-pre-wrap">{step.slice(0, 4000)}</pre>
        </details>
      ))}
    </details>
  );
}
