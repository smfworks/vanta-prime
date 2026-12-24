import { contextLabel, type Usage } from "../../contextMeter.js";
export function ContextMeter({
  historyLimit,
  attachments,
  tokens,
  text,
  usage,
}: {
  historyLimit?: number;
  attachments: number;
  tokens: number;
  text: string;
  usage?: Usage;
}) {
  return (
    <div className="text-xs text-vp-muted">
      {contextLabel(tokens, text, usage)}
      {attachments > 0 && <span> · {attachments} attachments excluded from estimate</span>}
      {historyLimit && (
        <div>
          <meter
            aria-label="Estimated history characters"
            max={historyLimit}
            value={Math.min(tokens * 4, historyLimit)}
          />{" "}
          {historyLimit.toLocaleString()} character history budget
        </div>
      )}
    </div>
  );
}
