import { CreateBot } from "./BotWizard.js";
import { useState } from "react";
import { Dialog } from "../ui/Dialog.js";
import { botHref } from "../../botNavigation.js";
import { matches, status } from "../../botSelectors.js";
import { Portrait } from "./BotRail.js";
import { useBots } from "./BotPlatformProvider.js";
export function BotChip() {
  const p = useBots();
  if (!p) return null;
  const current = p.selected?.name ?? (p.bots.length === 1 ? p.bots[0]?.name : "Bots") ?? "Bots";
  return (
    <button
      aria-label={current + " — Switch bot"}
      title="Switch bot"
      aria-keyshortcuts="Control+Shift+B Meta+Shift+B"
      className="flex min-w-0 max-w-24 lg:max-w-40 items-center gap-2 rounded-md bg-vp-fill px-2 py-1 text-sm"
      onClick={p.open}
    >
      <span className="truncate">{current}</span>{" "}
      <span aria-hidden="true">
        {p.bots.some((b) => b.unread) ? "●" : p.bots.some((b) => b.active.length) ? "…" : "▾"}
      </span>
    </button>
  );
}
export function BotSwitcher({ close }: { close: () => void }) {
  const p = useBots()!;
  const [q, set] = useState("");
  const rows = p.bots.filter((b) => matches(b, q));
  return (
    <Dialog title="Switch bot" onClose={close}>
      <input
        autoFocus
        aria-label="Find a bot"
        placeholder="Search bots…"
        className="vp-control my-3 w-full p-3"
        value={q}
        onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && rows[0]) {
            location.hash = botHref(rows[0].botId, "chat");
            close();
          }
        }}
      />
      {rows.map((b) => (
        <a
          key={b.botId}
          href={botHref(b.botId, "chat")}
          onClick={close}
          className="flex items-center gap-3 rounded-lg p-2 hover:bg-vp-fill"
        >
          <Portrait bot={b} />
          {b.name} · {b.botId} · {status(b)}
        </a>
      ))}
      <div className="mt-4 flex flex-wrap gap-2 justify-between">
        <CreateBot done={close} />
        <a onClick={close} href="#/fleet">
          Fleet
        </a>
        <a onClick={close} href="#/chat">
          Operator console
        </a>
        <button onClick={close}>Close</button>
      </div>
    </Dialog>
  );
}
