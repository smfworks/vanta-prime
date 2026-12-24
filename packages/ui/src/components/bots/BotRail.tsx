import { useRef, useEffect } from "react";
import { Avatar } from "../ui/Avatar.js";
import { status } from "../../botSelectors.js";
import { botHref } from "../../botNavigation.js";
import type { Bot } from "../../botStore.js";
import { useBots } from "./BotPlatformProvider.js";
export function Raster({ botId, assetId }: { botId: string; assetId: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const platform = useBots();
  useEffect(() => {
    let live = true;
    platform?.client
      .call<{ pixels: string; assetId: string }>("studio.image", { botId })
      .then((image) => {
        if (!live || image.assetId !== assetId) return;
        const data = Uint8ClampedArray.from(atob(image.pixels), (c) => c.charCodeAt(0));
        canvas.current?.getContext("2d")?.putImageData(new ImageData(data, 64, 64), 0, 0);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [platform?.client, botId, assetId]);
  return (
    <canvas
      aria-hidden="true"
      width={64}
      height={64}
      ref={canvas}
      className="size-10 rounded-full"
    />
  );
}
export function Portrait({ bot: b }: { bot: Bot }) {
  return (
    <span
      className={
        "relative inline-flex rounded-full " + (b.active.length ? "ring-2 ring-current" : "")
      }
    >
      {b.identity.avatar.assetId ? (
        <Raster botId={b.botId} assetId={b.identity.avatar.assetId} />
      ) : (
        <Avatar name={b.identity.avatar.glyph || b.name} accent={b.identity.accentColor} />
      )}
      <span
        aria-hidden="true"
        className="absolute -right-1 -bottom-1 rounded-full bg-vp-surface text-xs font-bold"
      >
        {b.approval ? (
          "?"
        ) : b.status === "paused" ? (
          <svg viewBox="0 0 12 12" aria-hidden="true" className="size-3 fill-current">
            <rect x="2.5" y="2" width="2.5" height="8" rx="0.5" />
            <rect x="7" y="2" width="2.5" height="8" rx="0.5" />
          </svg>
        ) : status(b) === "failed" ? (
          "!"
        ) : b.active.length ? (
          "…"
        ) : null}
      </span>
      {b.unread && (
        <span
          aria-label="Unread activity"
          role="img"
          className="absolute -right-1 top-0 size-3 rounded-full border-2 border-vp-surface bg-current"
        />
      )}
    </span>
  );
}
export function BotRail() {
  const p = useBots();
  if (!p || p.bots.length < 2) return null;
  return (
    <nav
      aria-label="Bot rail"
      className="sticky top-0 hidden h-dvh w-16 shrink-0 flex-col items-center gap-3 border-r border-vp-border bg-vp-navigation py-3 text-sm lg:flex"
    >
      <a href="#/fleet">Fleet</a>
      <button onClick={p.open} aria-label="Find bot">
        Find
      </button>
      <div
        className="vp-scroll flex w-full flex-1 flex-col overflow-y-auto"
        onKeyDown={(e) => {
          const links = [...e.currentTarget.querySelectorAll("a")];
          const i = links.indexOf(document.activeElement as HTMLAnchorElement);
          const next = (
            { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: links.length - 1 } as Record<
              string,
              number
            >
          )[e.key];
          if (next !== undefined) {
            e.preventDefault();
            links[(next + links.length) % links.length]?.focus();
          }
        }}
      >
        {p.bots
          .filter((b) => b.status !== "archived")
          .map((b) => {
            const label = [
              b.name,
              b.botId,
              b.identity.role,
              status(b),
              b.approval ? "approval required" : "",
              b.unread ? "unread" : "",
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <a
                className="grid min-h-14 place-items-center border-l-4 border-transparent aria-[current=page]:border-current aria-[current=page]:bg-vp-fill"
                key={b.botId}
                href={botHref(b.botId, "chat")}
                aria-current={p.selected === b ? "page" : undefined}
                aria-label={label}
                title={label}
              >
                <Portrait bot={b} />
              </a>
            );
          })}
      </div>
      <a href="#/settings" aria-label="Admin — Installation settings" title="Installation settings">
        Admin
      </a>
    </nav>
  );
}
