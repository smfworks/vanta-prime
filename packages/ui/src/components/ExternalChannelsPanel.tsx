import { useState } from "react";
import {
  CHANNEL_ISOLATION_NOTICE,
  pendingChannelApprovals,
  shortHash,
  type ChannelReceiptView,
  type ChannelView,
  type PendingApprovalView,
  type Phase6Tone,
} from "../phase6Ui.js";
import { IconRefresh, IconSend } from "./icons.js";
import { SectionTitle } from "./primitives.js";

const BADGE_TONES: Record<Phase6Tone, string> = {
  muted: "border-vp-border/80 bg-vp-void/50 text-vp-muted",
  verified: "border-vp-verified/40 bg-vp-verified/10 text-vp-verified",
  block: "border-vp-block/40 bg-vp-block/10 text-vp-block",
  warn: "border-vp-warn/40 bg-vp-warn/10 text-vp-warn",
};

type ChannelsTab = "channels" | "receipts";

function StatusBadge({ status, tone }: { status: string; tone: Phase6Tone }) {
  return (
    <span
      className={`rounded-full border px-2 py-0.5 font-mono text-[9px] uppercase tracking-[0.14em] ${BADGE_TONES[tone]}`}
    >
      {status.replaceAll("_", " ")}
    </span>
  );
}

function receiptTone(outcome: string): Phase6Tone {
  if (outcome === "ok") return "verified";
  if (outcome === "denied" || outcome === "fail") return "block";
  return "muted";
}

export function ExternalChannelsPanel({
  channels,
  receipts,
  approvals,
  busy,
  onRefresh,
  onRespondApproval,
}: {
  channels: ChannelView[];
  receipts: ChannelReceiptView[];
  approvals: PendingApprovalView[];
  busy: boolean;
  onRefresh: () => void;
  onRespondApproval: (id: string, approved: boolean) => void;
}) {
  const [tab, setTab] = useState<ChannelsTab>("channels");
  const pending = pendingChannelApprovals(approvals);

  return (
    <section id="channels" className="vp-panel overflow-hidden rounded-2xl">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vp-border/70 px-5 py-4">
        <SectionTitle
          icon={<IconSend />}
          kicker="Allowlists and origin grants"
          title="External Channels"
          meta={`${channels.length} channels · ${pending.length} pending`}
        />
        <button
          type="button"
          onClick={onRefresh}
          className="vp-button-ghost inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-[10px] font-medium"
        >
          <IconRefresh className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      <div className="space-y-4 p-5">
        <p
          data-channel-isolation="notice"
          className="rounded-xl border border-vp-electric/30 bg-vp-electric/10 px-3 py-2 text-xs leading-5 text-vp-text"
        >
          {CHANNEL_ISOLATION_NOTICE}
        </p>

        {pending.length > 0 ? (
          <div className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-[0.16em] text-vp-warn">
              Pending channel send approvals
            </h3>
            {pending.map((approval) => (
              <div
                key={approval.id}
                data-channel-approval={approval.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-vp-warn/40 bg-vp-warn/10 px-3 py-2"
              >
                <div className="min-w-0">
                  <div className="text-xs font-medium text-vp-text">{approval.summary}</div>
                  <div className="mt-1 font-mono text-[10px] text-vp-muted">
                    {approval.toolName}
                    {approval.riskLevel ? ` · ${approval.riskLevel}` : ""}
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onRespondApproval(approval.id, true)}
                    className="cursor-pointer rounded-lg border border-vp-verified/40 bg-vp-verified/10 px-3 py-1.5 text-[10px] font-medium text-vp-verified disabled:opacity-50"
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onRespondApproval(approval.id, false)}
                    className="cursor-pointer rounded-lg border border-vp-block/40 bg-vp-block/10 px-3 py-1.5 text-[10px] font-medium text-vp-block disabled:opacity-50"
                  >
                    Reject
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p data-channel-approval="none" className="text-[11px] text-vp-muted">
            No pending channel send approvals.
          </p>
        )}

        <div className="flex flex-wrap gap-2" role="tablist" aria-label="External channel views">
          {(
            [
              ["channels", "Channels"],
              ["receipts", "Delivery receipts"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`cursor-pointer rounded-lg px-3 py-1.5 text-[10px] font-medium ${
                tab === id
                  ? "border border-vp-electric/40 bg-vp-electric/10 text-vp-electric"
                  : "vp-button-ghost"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === "channels" ? (
          channels.length === 0 ? (
            <p className="text-xs text-vp-muted">No external channels configured.</p>
          ) : (
            <ul className="space-y-2">
              {channels.map((channel) => (
                <li
                  key={channel.id}
                  data-channel-id={channel.id}
                  className="rounded-xl border border-vp-border/70 bg-vp-void/40 px-3 py-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-xs text-vp-text">{channel.id}</span>
                    <StatusBadge
                      status={channel.enabled ? channel.adapter : "disabled"}
                      tone={channel.enabled ? "verified" : "muted"}
                    />
                  </div>
                  <div data-channel-origin={channel.id} className="mt-1 font-mono text-[10px] text-vp-muted">
                    origin {channel.origin}
                  </div>
                  <div data-channel-host={channel.id} className="mt-1 font-mono text-[10px] text-vp-muted">
                    hosts {channel.declaredHosts.join(", ") || "(none)"} · outbound{" "}
                    {channel.outboundHost || "—"}
                  </div>
                  <div
                    data-channel-allowlist={channel.id}
                    className="mt-1 font-mono text-[10px] text-vp-muted"
                  >
                    allowlist {channel.recipientAllowlist.join(", ") || "(empty)"}
                  </div>
                  <div data-channel-grant={channel.id} className="mt-1 text-[10px] text-vp-muted">
                    grants{" "}
                    {channel.allowedCapabilities.length > 0
                      ? channel.allowedCapabilities.join(", ")
                      : "(empty intersection)"}
                  </div>
                </li>
              ))}
            </ul>
          )
        ) : receipts.length === 0 ? (
          <p className="text-xs text-vp-muted">No channel delivery receipts.</p>
        ) : (
          <ul className="space-y-2">
            {receipts.map((receipt) => (
              <li
                key={receipt.id}
                data-channel-receipt={receipt.id}
                className="rounded-xl border border-vp-border/70 bg-vp-void/40 px-3 py-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-xs text-vp-text">
                    {receipt.channelId} · {receipt.recipient}
                  </span>
                  <StatusBadge status={receipt.outcome} tone={receiptTone(receipt.outcome)} />
                </div>
                <div className="mt-1 font-mono text-[10px] text-vp-muted">
                  {receipt.code} · sha256 {shortHash(receipt.messageSha256)}
                  {receipt.httpStatus ? ` · HTTP ${receipt.httpStatus}` : ""}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
