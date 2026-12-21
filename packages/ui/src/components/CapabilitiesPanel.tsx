import { groupCapabilities } from "../capabilityGroups.js";
import type { CapMeta, CapState, SettingsShape } from "../types.js";
import { CapabilityCard } from "./CapabilityCard.js";
import { IconShield } from "./icons.js";
import { SectionTitle } from "./primitives.js";

export function CapabilitiesPanel({
  meta,
  settings,
  enabledCount,
  onToggle,
  onApproval,
}: {
  meta: CapMeta[];
  settings: SettingsShape | null;
  enabledCount: number;
  onToggle: (key: string, enabled: boolean) => void;
  onApproval: (key: string, approval: "ask" | "allow") => void;
}) {
  const groups = groupCapabilities(meta);

  return (
    <section
      id="capabilities"
      className="vp-panel vp-panel-top-line overflow-hidden rounded-2xl p-5"
    >
      <SectionTitle
        icon={<IconShield />}
        kicker="Security posture"
        title="Capabilities"
        meta={`${enabledCount} of ${meta.length} online`}
      />
      <p className="mt-3 text-[11px] leading-5 text-vp-muted">
        Every privileged capability starts off. Enable only what the
        mission needs; approvals stay with the operator.
      </p>
      {meta.length === 0 ? (
        <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className="vp-shimmer h-36 rounded-xl border border-vp-border/60"
            />
          ))}
        </div>
      ) : (
        <div className="mt-5 space-y-5">
          {groups.map((group) => (
            <article
              key={group.id}
              data-capability-group={group.id}
              className="rounded-2xl border border-vp-border/70 bg-vp-void/25 p-4"
            >
              <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
                <div>
                  <div className="font-mono text-[9px] uppercase tracking-[0.18em] text-vp-electric">
                    {group.kicker}
                  </div>
                  <h3 className="text-sm font-semibold text-vp-text">{group.title}</h3>
                </div>
                <span className="font-mono text-[10px] text-vp-muted">
                  {group.capabilities.filter((cap) => settings?.capabilities[cap.key]?.enabled).length}
                  /{group.capabilities.length} online
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                {group.capabilities.map((cap) => {
                  const state = settings?.capabilities[cap.key] ?? {
                    enabled: false,
                    approval: cap.defaultApproval,
                  };
                  return (
                    <CapabilityCard
                      key={cap.key}
                      cap={cap}
                      state={state}
                      onToggle={(enabled) => onToggle(cap.key, enabled)}
                      onApproval={(approval) => onApproval(cap.key, approval)}
                    />
                  );
                })}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
