import type { FormEvent } from "react";
import type { SourceShape } from "../types.js";
import { Button, Card, EmptyState, TextArea, TextField, listItemClass } from "./primitives.js";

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
    <Card
      id="sources"
      title="Sources"
      description="Documents that agents may cite. Regulatory Mode answers only from these."
    >
      {sources.length === 0 ? (
        <EmptyState title="No sources yet">
          Add a document below. In Regulatory Mode, answers are withheld until there is one.
        </EmptyState>
      ) : (
        <ul className="space-y-3">
          {sources.map((source) => (
            <li
              key={source.id}
              data-source={source.id}
              className={`${listItemClass()} flex flex-wrap items-start justify-between gap-3`}
            >
              <div className="min-w-0 flex-1 basis-60">
                <h3 className="text-sm font-medium">{source.title}</h3>
                <p className="mt-1 flex flex-wrap gap-x-3 text-xs text-vp-muted">
                  <span className="font-mono">{source.id}</span>
                  <span>version {source.version}</span>
                  <span className="font-mono" title={source.sha256}>
                    sha256 {source.sha256.slice(0, 12)}…
                  </span>
                  {source.uri ? <span>{source.uri}</span> : null}
                </p>
              </div>
              <Button
                size="sm"
                variant="danger"
                aria-label={`Remove ${source.id}`}
                onClick={() => onRemove(source.id)}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={onIngest} className="mt-6 space-y-4 border-t border-vp-border pt-5">
        <h3 className="text-sm font-semibold">Add a source</h3>
        <div className="grid items-start gap-4 sm:grid-cols-3">
          <TextField
            label="Title"
            value={srcTitle}
            onChange={onTitle}
            placeholder="Regulation title"
          />
          <TextField
            label="Address (optional)"
            value={srcUri}
            onChange={onUri}
            placeholder="https://example.com/rule"
          />
          <TextField label="Version" value={srcVersion} onChange={onVersion} placeholder="1" />
        </div>
        <TextArea
          label="Source text"
          rows={5}
          value={srcText}
          onChange={onText}
          placeholder="Paste source text…"
          hint="Citations are checked against this exact text."
        />
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={!srcTitle.trim() || !srcText.trim()}>
            Add source
          </Button>
        </div>
      </form>
    </Card>
  );
}
