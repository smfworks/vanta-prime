import { useEffect, useRef } from "react";
import { groupCapabilities, type CapabilityMode } from "../capabilityGroups.js";
import type { PolicyVerdict } from "../policyTest.js";
import type { CapMeta, SettingsShape } from "../types.js";
import { CapabilityCard } from "./CapabilityCard.js";
import { IconShield } from "./icons.js";
import { SectionTitle, Skeleton } from "./primitives.js";
import { PolicyTester } from "./settings/PolicyTester.js";
import { PostureSelector, type PosturePresetView } from "./settings/PostureSelector.js";
import { Switch } from "./ui/Switch.js";

export function CapabilitiesPanel({
  meta,
  settings,
  presets,
  enabledCount,
  online,
  focusKey,
  onMode,
  onPreset,
  onRegulatory,
  onTestPolicy,
}: {
  meta: CapMeta[];
  settings: SettingsShape | null;
  presets: readonly PosturePresetView[];
  enabledCount: number;
  online: boolean;
  /** The capability a link asked for. It is shown, never changed. */
  focusKey?: string;
  onMode: (cap: CapMeta, mode: CapabilityMode) => void;
  onPreset: (preset: PosturePresetView) => void;
  onRegulatory: () => void;
  onTestPolicy: (params: Record<string, unknown>) => Promise<PolicyVerdict>;
}) {
  const panel = useRef<HTMLElement | null>(null);
  const ready = meta.length > 0 && settings !== null;

  useEffect(() => {
    if (!ready || !focusKey) return;
    const card = [
      ...(panel.current?.querySelectorAll<HTMLElement>("[data-capability]") ?? []),
    ].find((node) => node.dataset.capability === focusKey);
    card?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
    card?.scrollIntoView({ block: "center" });
  }, [ready, focusKey]);

  return (
    <section
      id="capabilities"
      ref={panel}
      className="vp-panel space-y-6 rounded-[10px] p-4 sm:p-5"
    >
      <SectionTitle
        icon={<IconShield />}
        kicker="Everything starts off. Turn on only what the work needs."
        title="Permissions"
        meta={`${enabledCount} of ${meta.length} on`}
      />
      {!ready ? (
        <Skeleton />
      ) : (
        <>
          <PostureSelector
            presets={presets}
            settings={settings}
            meta={meta}
            disabled={!online}
            onApply={onPreset}
          />
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-vp-border p-4">
            <div className="min-w-0 flex-1 basis-60">
              <h3 className="text-sm font-semibold text-vp-text">Regulatory Mode</h3>
              <p className="mt-1 text-xs leading-5 text-vp-muted">
                Answers may only use validated sources and must cite them.
              </p>
            </div>
            <Switch
              label="Regulatory mode"
              checked={settings.regulatory.enabled}
              disabled={!online}
              onChange={onRegulatory}
            />
          </div>
          <PolicyTester settings={settings} onTest={onTestPolicy} />
          <p className="text-xs leading-5 text-vp-muted">
            <strong className="text-vp-text">Off</strong> blocks the action.{" "}
            <strong className="text-vp-text">Ask me</strong> waits for your approval each time.{" "}
            <strong className="text-vp-text">Allow</strong> runs it without asking.
          </p>
          {groupCapabilities(meta).map((group) => (
            <section
              key={group.id}
              data-capability-group={group.id}
              aria-labelledby={`capability-group-${group.id}`}
            >
              <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
                <div>
                  <h3
                    id={`capability-group-${group.id}`}
                    className="text-sm font-semibold text-vp-text"
                  >
                    {group.title}
                  </h3>
                  <p className="text-xs text-vp-muted">{group.kicker}</p>
                </div>
                <span className="text-xs text-vp-muted">
                  {group.capabilities.filter((cap) => settings.capabilities[cap.key]?.enabled).length}{" "}
                  of {group.capabilities.length} on
                </span>
              </div>
              <ul className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">
                {group.capabilities.map((cap) => (
                  <CapabilityCard
                    key={cap.key}
                    cap={cap}
                    state={settings.capabilities[cap.key]}
                    highlighted={cap.key === focusKey}
                    disabled={!online}
                    onMode={(mode) => onMode(cap, mode)}
                  />
                ))}
              </ul>
            </section>
          ))}
        </>
      )}
    </section>
  );
}
