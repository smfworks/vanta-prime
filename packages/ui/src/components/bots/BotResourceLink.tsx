import { useState } from "react";
import { botHref } from "../../botNavigation.js";
import { useBots } from "./BotPlatformProvider.js";

export function BotResourceLink({
  section,
  id,
}: {
  section: "studio" | "skills" | "automations" | "workflows";
  id?: string;
}) {
  const platform = useBots();
  const [selection, choose] = useState("");
  const bots = platform?.bots.filter((b) => !id || b.botId === id);
  if (!bots?.length) return null;
  const bot = bots.find((b) => b.botId === selection) ?? bots[0];
  const href = section === "studio" ? botHref(bot.botId) + "/studio" : botHref(bot.botId, section);
  return (
    <div className="my-2 flex flex-wrap items-center gap-2 text-sm">
      {!id && (
        <label>
          Bot{" "}
          <select
            className="vp-control rounded-lg p-2"
            value={bot.botId}
            onChange={(e) => choose(e.target.value)}
          >
            {bots.map((b) => (
              <option key={b.botId} value={b.botId}>
                {b.name} · {b.botId}
              </option>
            ))}
          </select>
        </label>
      )}
      <a className="underline" href={href}>
        {section === "studio" ? "Open Bot Studio" : "Manage bot " + section}
      </a>
    </div>
  );
}
