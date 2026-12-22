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
  type ProviderCatalog,
  type ProviderHealthShape,
} from "../phase6Ui.js";
import { IconRefresh } from "./icons.js";
import { Button, Card, EmptyState, StatusBadge, Tabs } from "./primitives.js";

const TABS = [
  { id: "providers", label: "Providers" },
  { id: "artifacts", label: "Media artifacts" },
] as const;

type ProvidersMediaTab = (typeof TABS)[number]["id"];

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
    <Card
      id="providers"
      title="Providers & media"
      description="The models your agents use, in fallback order, and the media they made."
      actions={
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={onCheckHealth} disabled={busy}>
            {busy ? "Checking…" : "Check health"}
          </Button>
          <Button size="sm" onClick={onRefresh}>
            <IconRefresh className="h-3.5 w-3.5" /> Refresh
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <Tabs label="Providers and media views" value={tab} tabs={TABS} onChange={setTab}>
          {tab === "providers" ? (
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="space-y-3">
                <h3 className="text-sm font-semibold">Fallback chains</h3>
                <ul className="space-y-2">
                  {PROVIDER_ROLES.map((role) => {
                    const chain = roleChain(catalog, role);
                    const declared = providersForRole(catalog, role);
                    return (
                      <li
                        key={role}
                        data-provider-role={role}
                        className="rounded-[10px] border border-vp-border px-3 py-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono text-xs text-vp-text">{role}</span>
                          <span className="font-mono text-xs text-vp-muted">
                            {declared.length} declared
                          </span>
                        </div>
                        <div
                          data-provider-chain={role}
                          className="mt-1 font-mono text-xs text-vp-muted"
                        >
                          {chain.length > 0 ? chain.join(" → ") : "(none)"}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>

              <div className="space-y-3">
                <h3 className="text-sm font-semibold">Configured providers</h3>
                {entries.length === 0 ? (
                  <EmptyState title="No providers configured" />
                ) : (
                  <ul className="space-y-2">
                    {entries.map((entry) => {
                      const result = healthMap.get(entry.id);
                      return (
                        <li
                          key={entry.id}
                          data-provider-id={entry.id}
                          className="rounded-[10px] border border-vp-border px-3 py-2"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono text-xs text-vp-text">
                              {entry.label || entry.id}
                            </span>
                            <StatusBadge status={healthLabel(result)} tone={healthTone(result)} />
                          </div>
                          <div className="mt-1 font-mono text-xs text-vp-muted">
                            {entry.id}
                            {catalog?.activeId === entry.id ? " · active" : ""}
                            {` · ${entry.kind}`}
                          </div>
                          <div className="mt-1 text-xs text-vp-muted">
                            roles {entry.roles.join(", ") || "(none)"}
                          </div>
                          <div
                            data-provider-host={entry.id}
                            className="mt-1 font-mono text-xs text-vp-muted"
                          >
                            hosts {entry.declaredHosts.join(", ") || "(none)"}
                          </div>
                          <div
                            data-provider-health={entry.id}
                            className="mt-1 font-mono text-xs text-vp-muted"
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
                <h3 className="text-sm font-semibold">Content-addressed artifacts</h3>
                {artifacts.length === 0 ? (
                  <EmptyState title="No media artifacts stored" />
                ) : (
                  <ul className="space-y-2">
                    {artifacts.map((artifact) => (
                      <li key={artifact.artifactId}>
                        <button
                          type="button"
                          data-artifact-id={artifact.artifactId}
                          onClick={() => onSelectArtifact(artifact.artifactId)}
                          className={`block w-full cursor-pointer rounded-[10px] border p-3.5 text-left [overflow-wrap:anywhere] ${
                            selectedArtifact?.artifactId === artifact.artifactId
                              ? "border-vp-electric/40 bg-vp-electric/10"
                              : "border-vp-border"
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
                            className="mt-1 font-mono text-xs text-vp-muted"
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
                <h3 className="text-sm font-semibold">Provenance</h3>
                {selectedArtifact ? (
                  <div
                    data-artifact-detail={selectedArtifact.artifactId}
                    className="space-y-2 rounded-[10px] border border-vp-border p-3 font-mono text-xs text-vp-muted"
                  >
                    <div>provider {selectedArtifact.provenance.providerId}</div>
                    <div>model {selectedArtifact.provenance.model}</div>
                    <div>prompt {shortHash(selectedArtifact.provenance.promptSha256)}</div>
                    <div>sidecar {shortHash(selectedArtifact.sidecarSha256)}</div>
                    <div data-artifact-audit={selectedArtifact.artifactId}>
                      audit {shortHash(selectedArtifact.provenance.auditEntryHash)} · seq{" "}
                      {selectedArtifact.provenance.auditSeq}
                    </div>
                    <div className="break-all text-vp-text">{selectedArtifact.artifactSha256}</div>
                  </div>
                ) : (
                  <p className="text-xs text-vp-muted">
                    Select an artifact to inspect its provenance sidecar and audit binding.
                  </p>
                )}
              </div>
            </div>
          )}
        </Tabs>
      </div>
    </Card>
  );
}
