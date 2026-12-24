import { EmptyState } from "../ui/EmptyState.js";
import { CreateBot } from "./BotWizard.js";
import { useState } from "react";
import { matches } from "../../botSelectors.js";
import { BotCard } from "./BotCard.js";
import { useBots } from "./BotPlatformProvider.js";
export function FleetOverview() {
  const { bots, stale } = useBots()!;
  const [q, query] = useState(""),
    [filter, set] = useState(""),
    [sort, order] = useState("Recent"),
    [list, toggle] = useState(false);
  const rows = bots
    .filter((b) => matches(b, q, filter))
    .sort((a, b) =>
      sort === "Name"
        ? a.name.localeCompare(b.name)
        : sort === "Created"
          ? b.createdAt.localeCompare(a.createdAt)
          : (b.latest?.timestamp ?? 0) - (a.latest?.timestamp ?? 0)
    );
  return (
    <section className="space-y-5 py-3">
      <p>
        {bots.length} bots · {bots.filter((b) => b.status === "active").length} active ·{" "}
        {bots.filter((b) => b.active.length).length} working ·{" "}
        {bots.filter((b) => b.approval).length} awaiting approval{" "}
        {stale && "· Showing cached status"}
      </p>
      <div className="flex flex-wrap gap-3">
        <CreateBot />
        <input
          aria-label="Search bots"
          className="vp-control min-w-0 rounded-lg p-2"
          placeholder="Search bots…"
          value={q}
          onChange={(e) => query(e.target.value)}
        />
        <select
          className="vp-control rounded-lg p-2"
          aria-label="Status"
          onChange={(e) => set(e.target.value)}
        >
          <option value="">All statuses</option>
          {["active", "working", "failed", "paused", "archived"].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <select
          className="vp-control rounded-lg p-2"
          aria-label="Sort"
          onChange={(e) => order(e.target.value)}
        >
          {["Recent", "Name", "Created"].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <button onClick={() => toggle(!list)}>{list ? "Grid" : "List"}</button>
      </div>
      {!rows.length && <EmptyState title={bots.length ? "No matches" : "No bots provisioned yet."}>{bots.length ? "Try another name or change the status filter." : "Create a bot to start a conversation."}</EmptyState>}
      <div
        className={
          "grid gap-4 " + (list ? "" : "grid-cols-[repeat(auto-fit,minmax(min(100%,300px),1fr))]")
        }
      >
        {rows.map((bot) => (
          <BotCard compact={list} key={bot.botId} bot={bot} />
        ))}
      </div>
    </section>
  );
}
