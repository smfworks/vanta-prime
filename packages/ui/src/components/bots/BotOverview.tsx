import { BotCard } from "./BotCard.js";
import type { Bot } from "../../botStore.js";
import { botHref } from "../../botNavigation.js";
import type { Thread } from "./BotContextSidebar.js";
export function BotOverview({ bot, threads }: { bot: Bot; threads: Thread[] }) {
  return (
    <div className="grid gap-5 md:grid-cols-2">
      <BotCard bot={bot} />
      <section className="space-y-3">
        <h2 className="font-semibold">Recent conversations</h2>
        {threads.slice(0, 6).map((t) => (
          <a
            key={t.sessionId}
            href={botHref(bot.botId, "chat", t.sessionId)}
            className="block truncate"
          >
            {t.title || "Untitled session"}
          </a>
        ))}
        <h2 className="font-semibold">Enabled capabilities</h2>
        <p className="text-sm text-vp-muted">
          {Object.entries(bot.capabilities)
            .filter(([, c]) => c.enabled)
            .map(([key]) => key)
            .join(", ") || "None"}
        </p>
      </section>
    </div>
  );
}
