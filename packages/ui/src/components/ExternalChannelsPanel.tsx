import { useState } from "react";
import {
  CHANNEL_ISOLATION_NOTICE,
  pendingChannelApprovals,
  shortHash,
  type ChannelReceiptView,
  type ChannelView,
  type Phase6Tone,
} from "../phase6Ui.js";
import { IconRefresh } from "./icons.js";
import type { ApprovalRecord } from "../types.js";
import { ApprovalCard } from "./approvals/ApprovalCard.js";
import { Button, Card, EmptyState, StatusBadge, Tabs, listItemClass } from "./primitives.js";

const TABS = [
  { id: "channels", label: "Channels" },
  { id: "receipts", label: "Delivery receipts" },
] as const;

type ChannelsTab = (typeof TABS)[number]["id"];

function receiptTone(outcome: string): Phase6Tone {
  if (outcome === "ok") return "verified";
  if (outcome === "denied" || outcome === "fail") return "block";
  return "muted";
}

export function ExternalChannelsPanel({
  channels,
  receipts,
  approvals,
  responding,
  busy,
  onRefresh,
  onRespondApproval,
}: {
  channels: ChannelView[];
  receipts: ChannelReceiptView[];
  approvals: ApprovalRecord[];
  responding: ReadonlySet<string>;
  busy: boolean;
  onRefresh: () => void;
  onRespondApproval: (id: string, approved: boolean) => void;
}) {
  const [tab, setTab] = useState<ChannelsTab>("channels");
  const pending = pendingChannelApprovals(approvals);

  return (
    <Card
      id="channels"
      title="Channels"
      description="Outside services your agents can send messages to."
      actions={
        <Button size="sm" onClick={onRefresh} disabled={busy}>
          <IconRefresh className="h-3.5 w-3.5" /> Refresh
        </Button>
      }
    >
      <div className="space-y-4">
        <p data-channel-isolation="notice" className="text-sm text-vp-muted">
          {CHANNEL_ISOLATION_NOTICE}
        </p>

        {pending.length > 0 ? (
          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-vp-warn">Pending channel send approvals</h3>
            {pending.map((approval) => (
              <div key={approval.id} data-channel-approval={approval.id}>
                <ApprovalCard
                  approval={approval}
                  responding={responding.has(approval.id)}
                  onRespond={onRespondApproval}
                />
              </div>
            ))}
          </div>
        ) : (
          <p data-channel-approval="none" className="text-xs text-vp-muted">
            No pending channel send approvals.
          </p>
        )}

        <Tabs label="External channel views" value={tab} tabs={TABS} onChange={setTab}>
          {tab === "channels" ? (
            channels.length === 0 ? (
              <EmptyState title="No external channels configured" />
            ) : (
              <ul className="space-y-2">
                {channels.map((channel) => (
                  <li key={channel.id} data-channel-id={channel.id} className={listItemClass()}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-xs text-vp-text">{channel.id}</span>
                      <StatusBadge
                        status={channel.enabled ? channel.adapter : "disabled"}
                        tone={channel.enabled ? "verified" : "muted"}
                      />
                    </div>
                    <div
                      data-channel-origin={channel.id}
                      className="mt-1 font-mono text-xs text-vp-muted"
                    >
                      Origin {channel.origin}
                    </div>
                    <div
                      data-channel-host={channel.id}
                      className="mt-1 font-mono text-xs text-vp-muted"
                    >
                      Hosts {channel.declaredHosts.join(", ") || "(none)"} · outbound{" "}
                      {channel.outboundHost || "—"}
                    </div>
                    <div
                      data-channel-allowlist={channel.id}
                      className="mt-1 font-mono text-xs text-vp-muted"
                    >
                      Can send to {channel.recipientAllowlist.join(", ") || "nobody"}
                    </div>
                    <div data-channel-grant={channel.id} className="mt-1 text-xs text-vp-muted">
                      Permissions{" "}
                      {channel.allowedCapabilities.length > 0
                        ? channel.allowedCapabilities.join(", ")
                        : "none"}
                    </div>
                  </li>
                ))}
              </ul>
            )
          ) : receipts.length === 0 ? (
            <EmptyState title="No channel delivery receipts" />
          ) : (
            <ul className="space-y-2">
              {receipts.map((receipt) => (
                <li key={receipt.id} data-channel-receipt={receipt.id} className={listItemClass()}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-xs text-vp-text">
                      {receipt.channelId} · {receipt.recipient}
                    </span>
                    <StatusBadge status={receipt.outcome} tone={receiptTone(receipt.outcome)} />
                  </div>
                  <div className="mt-1 font-mono text-xs text-vp-muted">
                    {receipt.code} · sha256 {shortHash(receipt.messageSha256)}
                    {receipt.httpStatus ? ` · HTTP ${receipt.httpStatus}` : ""}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Tabs>
      </div>
    </Card>
  );
}
