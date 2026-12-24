import { IconAlert, IconRefresh } from "../icons.js";
import { Button } from "./Button.js";

export function ErrorState({
  title,
  detail,
  onRetry,
}: {
  title: string;
  detail?: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 [overflow-wrap:anywhere] rounded-[var(--vp-card-radius)] border border-vp-block/40 bg-vp-block/10 px-4 py-3"
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span className="mt-1 text-vp-block">
          <IconAlert />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-vp-text">{title}</p>
          {detail ? <p className="break-words text-sm text-vp-muted">{detail}</p> : null}
        </div>
      </div>
      {onRetry ? (
        <Button size="sm" onClick={onRetry}>
          <IconRefresh className="h-3.5 w-3.5" /> Retry
        </Button>
      ) : null}
    </div>
  );
}
