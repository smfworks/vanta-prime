import type { Bot } from "../../botStore.js";
import { botHref } from "../../botNavigation.js";
import { status } from "../../botSelectors.js";
import { Portrait } from "./BotRail.js";
export function BotCard({ bot: b, compact = false }: { bot: Bot; compact?: boolean }) {
  return (
    <article
      className={
        "flex min-w-0 flex-col gap-3 rounded-xl border border-vp-border bg-vp-surface text-sm [overflow-wrap:anywhere] " +
        (compact ? "p-3 xl:flex-row xl:items-center xl:justify-between" : "p-5")
      }
      style={{ borderTopColor: b.identity.accentColor }}
    >
      <div className="flex items-center gap-3">
        <Portrait bot={b} />
        <div className="min-w-0">
          <h2 className="text-lg font-semibold">
            <a href={botHref(b.botId)}>{b.name}</a>
          </h2>
          {b.botId} · {status(b)} {b.unread ? "· Unread" : ""}
        </div>
      </div>
      {!compact && <p className="text-vp-muted">{b.identity.role || b.identity.tagline}</p>}
      {b.approval && <a href="#/activity/approvals">Approval required</a>}
      <p>
        {b.model || "Default model"} ·{" "}
        {Object.values(b.capabilities).filter((c) => c.enabled).length} capabilities
      </p>
      <p>
        {b.skills} skills · {b.automations} automations · {b.workflows} workflows
      </p>
      <p className="text-vp-muted">
        {b.active.length
          ? b.active.length + " running"
          : b.latest
            ? (b.latest.reason || b.latest.status) +
              " · " +
              new Date(b.latest.timestamp).toLocaleString()
            : "No activity yet"}
      </p>
      <div className="flex flex-wrap justify-between gap-3 font-semibold">
        <a href={botHref(b.botId)}>Overview</a>
        <a href={botHref(b.botId, "chat")}>Open chat →</a>
      </div>
    </article>
  );
}
