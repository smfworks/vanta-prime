import { useState } from "react";
import {
  PROVIDER_ROLES,
  formatBytes,
  healthById,
  healthLabel,
  healthTone,
  providersForRole,
  roleChain,
  shortHash,
  type ArtifactDetail,
  type ArtifactListItem,
  type Phase6Tone,
  type ProviderCatalog,
  type ProviderHealthShape,
} from "../phase6Ui.js";
import { IconRefresh, IconServer } from "./icons.js";
import { SectionTitle } from "./primitives.js";

const BADGE_TONES: Record<Phase6Tone, string> = {
  muted: "border-vp-border/80 bg-vp-void/50 text-vp-muted",
  verified: "border-vp-verified/40 bg-vp-verified/10 text-vp-verified",
  block: "border-vp-block/40 bg-vp-block/10 text-vp-block",
  warn: "border-vp-warn/40 bg-vp-warn/10 text-vp-warn",
};

type ProvidersMediaTab = "providers" | "artifacts";

function StatusBadge({ status, tone }: { status: string; tone: Phase6Tone }) {
  return (
    <span
      className={`rounded-full border px-2 py-0.5 font-mono text-[9px] uppercase tracking-[0.14em] ${BADGE_TONES[tone]}`}
    >
      {status.replaceAll("_", " ")}
    </span>
  );
}

export function ProvidersMediaPanel({
  catalog,
  health,
  artifacts,
  selectedArtifact,
  busy,
  onRefresh,
  onCheckHealth,
  onSelectArtifact,
}: {
  catalog: ProviderCatalog | null;
  health: ProviderHealthShape[];
  artifacts: ArtifactListItem[];
  selectedArtifact: ArtifactDetail | null;
  busy: boolean;
  onRefresh: () => void;
  onCheckHealth: () => void;
  onSelectArtifact: (artifactId: string) => void;
}) {
  const [tab, setTab] = useState<ProvidersMediaTab>("providers");
  const entries = catalog?.entries ?? [];
  const healthMap = healthById(health);

  return (
    <section id="providers" className="vp-panel overflow-hidden rounded-2xl">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vp-border/70 px-5 py-4">
        <SectionTitle
          icon={<IconServer />}
          kicker="Registry and content-addressed media"
          title="Providers & Media"
          meta={`${entries.length} providers · ${artifacts.length} artifacts`}
        />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onCheckHealth}
            disabled={busy}
            className="vp-button-ghost cursor-pointer rounded-lg px-3 py-1.5 text-[10px] font-medium disabled:cursor-not-allowed disabled:opacity-50"
          >
            Check health
          </button>
          <button
            type="button"
            onClick={onRefresh}
            className="vp-button-ghost inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-[10px] font-medium"
          >
            <IconRefresh className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>
      </div>

      <div className="space-y-4 p-5">
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Providers and media views">
          {(
            [
              ["providers", "Providers"],
              ["artifacts", "Media artifacts"],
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

        {tab === "providers" ? (
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-[0.16em] text-vp-muted">
                Fallback chains
              </h3>
              <ul className="space-y-2">
                {PROVIDER_ROLES.map((role) => {
                  const chain = roleChain(catalog, role);
                  const declared = providersForRole(catalog, role);
                  return (
                    <li
                      key={role}
                      data-provider-role={role}
                      className="rounded-xl border border-vp-border/70 bg-vp-void/40 px-3 py-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono text-xs text-vp-text">{role}</span>
                        <span className="font-mono text-[10px] text-vp-muted">
                          {declared.length} declared
                        </span>
                      </div>
                      <div
                        data-provider-chain={role}
                        className="mt-1 font-mono text-[10px] text-vp-muted"
                      >
                        {chain.length > 0 ? chain.join(" → ") : "(none)"}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>

            <div className="space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-[0.16em] text-vp-muted">
                Configured providers
              </h3>
              {entries.length === 0 ? (
                <p className="text-xs text-vp-muted">No providers configured.</p>
              ) : (
                <ul className="space-y-2">
                  {entries.map((entry) => {
                    const result = healthMap.get(entry.id);
                    return (
                      <li
                        key={entry.id}
                        data-provider-id={entry.id}
                        className="rounded-xl border border-vp-border/70 bg-vp-void/40 px-3 py-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono text-xs text-vp-text">
                            {entry.label || entry.id}
                          </span>
                          <StatusBadge
                            status={healthLabel(result)}
                            tone={healthTone(result)}
                          />
                        </div>
                        <div className="mt-1 font-mono text-[10px] text-vp-muted">
                          {entry.id}
                          {catalog?.activeId === entry.id ? " · active" : ""}
                          {` · ${entry.kind}`}
                        </div>
                        <div className="mt-1 text-[10px] text-vp-muted">
                          roles {entry.roles.join(", ") || "(none)"}
                        </div>
                        <div data-provider-host={entry.id} className="mt-1 font-mono text-[10px] text-vp-muted">
                          hosts {entry.declaredHosts.join(", ") || "(none)"}
                        </div>
                        <div
                          data-provider-health={entry.id}
                          className="mt-1 font-mono text-[10px] text-vp-muted"
                        >
                          secret {entry.secretRef} · {entry.secretStatus}
                          {result ? ` · ${result.latencyMs} ms` : ""}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-[0.16em] text-vp-muted">
                Content-addressed artifacts
              </h3>
              {artifacts.length === 0 ? (
                <p className="text-xs text-vp-muted">No media artifacts stored.</p>
              ) : (
                <ul className="space-y-2">
                  {artifacts.map((artifact) => (
                    <li key={artifact.artifactId}>
                      <button
                        type="button"
                        data-artifact-id={artifact.artifactId}
                        onClick={() => onSelectArtifact(artifact.artifactId)}
                        className={`w-full cursor-pointer rounded-xl border px-3 py-2 text-left ${
                          selectedArtifact?.artifactId === artifact.artifactId
                            ? "border-vp-electric/40 bg-vp-electric/10"
                            : "border-vp-border/70 bg-vp-void/40"
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono text-xs text-vp-text">
                            {artifact.artifactId}
                          </span>
                          <StatusBadge status={artifact.kind} tone="muted" />
                        </div>
                        <div
                          data-artifact-sha={artifact.artifactId}
                          className="mt-1 font-mono text-[10px] text-vp-muted"
                        >
                          sha256 {shortHash(artifact.artifactSha256)} · {artifact.mimeType} ·{" "}
                          {formatBytes(artifact.byteLength)}
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-[0.16em] text-vp-muted">
                Provenance
              </h3>
              {selectedArtifact ? (
                <div
                  data-artifact-detail={selectedArtifact.artifactId}
                  className="space-y-2 rounded-xl border border-vp-border/70 bg-vp-void/40 p-3 font-mono text-[10px] text-vp-muted"
                >
                  <div>provider {selectedArtifact.provenance.providerId}</div>
                  <div>model {selectedArtifact.provenance.model}</div>
                  <div>prompt {shortHash(selectedArtifact.provenance.promptSha256)}</div>
                  <div>sidecar {shortHash(selectedArtifact.sidecarSha256)}</div>
                  <div data-artifact-audit={selectedArtifact.artifactId}>
                    audit {shortHash(selectedArtifact.provenance.auditEntryHash)} · seq{" "}
                    {selectedArtifact.provenance.auditSeq}
                  </div>
                  <div className="break-all text-vp-text/80">
                    {selectedArtifact.artifactSha256}
                  </div>
                </div>
              ) : (
                <p className="text-xs text-vp-muted">
                  Select an artifact to inspect its provenance sidecar and audit binding.
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
