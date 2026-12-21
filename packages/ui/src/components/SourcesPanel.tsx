import type { FormEvent } from "react";
import type { SourceShape } from "../types.js";
import { IconDatabase, IconPlus, IconTrash } from "./icons.js";
import { SectionTitle } from "./primitives.js";

export function SourcesPanel({
  sources,
  srcTitle,
  srcUri,
  srcVersion,
  srcText,
  onTitle,
  onUri,
  onVersion,
  onText,
  onIngest,
  onRemove,
}: {
  sources: SourceShape[];
  srcTitle: string;
  srcUri: string;
  srcVersion: string;
  srcText: string;
  onTitle: (value: string) => void;
  onUri: (value: string) => void;
  onVersion: (value: string) => void;
  onText: (value: string) => void;
  onIngest: (event: FormEvent) => void;
  onRemove: (id: string) => void;
}) {
  return (
    <section
      id="sources"
      className="vp-panel overflow-hidden rounded-2xl"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vp-border/70 px-5 py-4">
        <SectionTitle
          icon={<IconDatabase />}
          kicker="Regulatory evidence"
          title="Validated Sources"
          meta={`${sources.length} registered`}
        />
        <span className="rounded-full border border-vp-border/80 bg-vp-void/50 px-2 py-1 font-mono text-[9px] uppercase tracking-wider text-vp-muted">
          SHA-256 · FTS5
        </span>
      </div>
      <div className="p-5">
        {sources.length === 0 ? (
          <div className="rounded-xl border border-dashed border-vp-border/80 bg-vp-void/30 px-4 py-6 text-center">
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full border border-vp-border/80 bg-vp-surface/60 text-vp-muted">
              <IconDatabase />
            </div>
            <div className="mt-3 text-xs font-medium text-vp-text">
              No sources registered
            </div>
            <div className="mt-1 text-[11px] text-vp-muted">
              Regulatory Mode holds the agent until evidence is
              validated.
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            {sources.map((s) => (
              <div
                key={s.id}
                className="flex items-start gap-3 rounded-xl border border-vp-border/80 bg-vp-void/35 p-3 transition hover:border-vp-electric/30"
              >
                <span className="mt-0.5 rounded-md border border-vp-electric/30 bg-vp-electric/10 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-vp-electric">
                  {s.id}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium text-vp-text">
                    {s.title}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[9px] text-vp-muted/80">
                    <span>v{s.version}</span>
                    <span className="text-vp-border">/</span>
                    <span>{s.sha256.slice(0, 12)}…</span>
                    {s.uri && (
                      <>
                        <span className="text-vp-border">/</span>
                        <span className="truncate">{s.uri}</span>
                      </>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onRemove(s.id)}
                  title={`Remove ${s.id}`}
                  aria-label={`Remove ${s.id}`}
                  className="vp-button-ghost flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-vp-muted hover:text-vp-block"
                >
                  <IconTrash className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        <form
          onSubmit={onIngest}
          className="mt-5 space-y-3 rounded-xl border border-vp-border/70 bg-vp-void/35 p-4"
        >
          <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.18em] text-vp-muted">
            <IconPlus className="h-3.5 w-3.5 text-vp-electric" />
            Register source
          </div>
          <div className="grid grid-cols-1 items-start gap-2 sm:grid-cols-6">
            <label className="block sm:col-span-2">
              <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                Title
              </span>
              <input
                value={srcTitle}
                onChange={(e) => onTitle(e.target.value)}
                placeholder="Regulation title"
                className="vp-control w-full rounded-lg px-3 py-2 text-xs"
              />
            </label>
            <label className="block sm:col-span-2">
              <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                URI
              </span>
              <input
                value={srcUri}
                onChange={(e) => onUri(e.target.value)}
                placeholder="Optional"
                className="vp-control w-full rounded-lg px-3 py-2 text-xs"
              />
            </label>
            <label className="block sm:col-span-2">
              <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                Version
              </span>
              <input
                value={srcVersion}
                onChange={(e) => onVersion(e.target.value)}
                placeholder="1"
                className="vp-control w-full rounded-lg px-3 py-2 text-xs"
              />
            </label>
            <label className="block sm:col-span-6">
              <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                Source text
              </span>
              <textarea
                value={srcText}
                onChange={(e) => onText(e.target.value)}
                placeholder="Paste source text…"
                rows={3}
                className="vp-control w-full rounded-lg px-3 py-2 text-xs"
              />
            </label>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="font-mono text-[9px] uppercase tracking-wider text-vp-muted/70">
              Writes are policy-gated.
            </span>
            <button
              type="submit"
              disabled={!srcTitle.trim() || !srcText.trim()}
              className="vp-button-primary cursor-pointer rounded-lg px-4 py-2 text-xs font-semibold disabled:cursor-not-allowed"
            >
              Ingest
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
