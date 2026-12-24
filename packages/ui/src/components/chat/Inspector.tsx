import { useId, type ReactNode } from "react";
import type { ChatTurn } from "../../chatStore.js";
import { formatDuration, totalTokens, toolPhrase } from "../../chatFormat.js";
import { IconX } from "../icons.js";
import { TabList, TabPanel } from "../ui/Tabs.js";
import { StepDetails } from "./ToolStep.js";

const TABS = [
  { id: "step", label: "Step" },
  { id: "sources", label: "Sources" },
  { id: "files", label: "Files" },
  { id: "cost", label: "Cost" },
] as const;

export type InspectorTab = (typeof TABS)[number]["id"];

export interface StepSelection {
  turnId: string;
  stepId: string;
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-vp-muted">{children}</p>;
}

function StepTab({ turns, selection }: { turns: ChatTurn[]; selection: StepSelection | null }) {
  const step = turns
    .find((turn) => turn.id === selection?.turnId)
    ?.steps.find((item) => item.id === selection?.stepId);
  if (!step)
    return <Empty>Expand a tool step and choose “Open in inspector” to see it here.</Empty>;
  const { verb, target } = toolPhrase(step);
  return (
    <>
      <h3 className="mb-3 font-semibold break-words">
        {verb} {target ? <span className="font-mono text-sm">{target}</span> : null}
      </h3>
      <p className="mb-2 text-xs">
        {step.approved === undefined ? "" : step.approved ? "Approval granted" : "Approval denied"}
      </p>
      <StepDetails step={step} />
    </>
  );
}

function SourcesTab({ turns }: { turns: ChatTurn[] }) {
  const citations = new Map(
    turns.flatMap((turn) => turn.citations).map((item) => [`${item.sourceId}-${item.handle}`, item])
  );
  if (citations.size === 0) {
    return (
      <Empty>
        No citations in this conversation yet. Answers cite sources when Regulatory Mode is on.{" "}
        <a href="#/library/sources" className="text-vp-electric underline">
          Manage sources
        </a>
      </Empty>
    );
  }
  return (
    <ul className="space-y-3">
      {[...citations].map(([key, item]) => (
        <li key={key} className="text-sm">
          <p className="font-medium break-words">{item.title}</p>
          <p className="text-xs break-words text-vp-muted">
            {item.sourceId} · version {item.version} · {item.location}
          </p>
          {item.uri ? (
            <p className="font-mono text-xs break-all text-vp-muted">{item.uri}</p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function FilesTab({ turns }: { turns: ChatTurn[] }) {
  const files = turns.flatMap((turn) => turn.files);
  if (files.length === 0) {
    return <Empty>No file changes seen in this conversation since the console connected.</Empty>;
  }
  return (
    <>
      <ul className="space-y-2">
        {files.map((file) => (
          <li key={file.snapshotId} className="text-sm">
            <span className="font-mono text-xs break-all">{file.path}</span>
            <span className="block text-xs text-vp-muted">Changed by {file.toolName}</span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-sm">
        <a href="#/activity/snapshots" className="text-vp-electric underline">
          Review or restore snapshots
        </a>
      </p>
    </>
  );
}

function CostTab({ turns }: { turns: ChatTurn[] }) {
  const measured = turns.filter((turn) => totalTokens(turn.usage) > 0);
  const sum = (pick: (turn: ChatTurn) => number | undefined): number =>
    measured.reduce((total, turn) => total + (pick(turn) ?? 0), 0);
  const rows: Array<[string, string]> = [
    ["Input tokens", sum((turn) => turn.usage?.promptTokens).toLocaleString("en-US")],
    ["Output tokens", sum((turn) => turn.usage?.completionTokens).toLocaleString("en-US")],
    ["Total tokens", sum((turn) => totalTokens(turn.usage)).toLocaleString("en-US")],
    ["Time", formatDuration(sum((turn) => turn.durationMs))],
    ["Price", "Unknown"],
  ];
  return (
    <>
      {measured.length === 0 ? (
        <Empty>No usage reported for this conversation since the console connected.</Empty>
      ) : (
        <dl className="space-y-2 text-sm">
          {rows.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-3">
              <dt className="text-vp-muted">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
          <p className="text-xs text-vp-muted">
            Covers {measured.length} turn{measured.length === 1 ? "" : "s"} sent from this console
            since it connected. The gateway does not price single conversations.
          </p>
        </dl>
      )}
      <p className="mt-3 text-sm">
        <a href="#/activity/observability" className="text-vp-electric underline">
          See usage across all runs
        </a>
      </p>
    </>
  );
}

export function Inspector({
  turns,
  tab,
  selection,
  onTab,
  onClose,
}: {
  turns: ChatTurn[];
  tab: InspectorTab;
  selection: StepSelection | null;
  onTab: (tab: InspectorTab) => void;
  onClose: () => void;
}) {
  const id = useId();
  const content: Record<InspectorTab, ReactNode> = {
    step: <StepTab turns={turns} selection={selection} />,
    sources: <SourcesTab turns={turns} />,
    files: <FilesTab turns={turns} />,
    cost: <CostTab turns={turns} />,
  };

  return (
    <aside
      id="inspector"
      aria-label="Inspector"
      className="vp-panel flex h-full min-h-0 flex-col overflow-hidden rounded-[var(--vp-card-radius)]"
    >
      <div className="flex items-center justify-between gap-1 [&>button]:shrink-0 [&>div]:min-w-0 border-b border-vp-border px-2 py-2">
        <TabList idBase={id} label="Inspector" value={tab} tabs={TABS} onChange={onTab} />
        <button
          type="button"
          aria-label="Close inspector"
          onClick={onClose}
          className="cursor-pointer rounded-md p-1.5 text-vp-muted hover:text-vp-text"
        >
          <IconX />
        </button>
      </div>
      <TabPanel
        idBase={id}
        value={tab}
        className="vp-scroll min-h-0 flex-1 overflow-y-auto p-4 focus-visible:outline-offset-[-2px]"
      >
        {content[tab]}
      </TabPanel>
    </aside>
  );
}
