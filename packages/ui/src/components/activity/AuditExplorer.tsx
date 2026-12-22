import { useEffect, useId, useRef, useState } from "react";
import {
  NO_AUDIT_FILTERS,
  OUTCOME_OPTIONS,
  RANGE_OPTIONS,
  addLive,
  addOlder,
  approvalIdOf,
  auditCsv,
  auditQueryParams,
  catchUp,
  describeAuditEvent,
  feedFromPage,
  hasAuditFilters,
  linkedSessionId,
  matchesAuditFilters,
  outcomeLabel,
  outcomeTone,
  parseAuditReason,
  showPending,
  type AuditCheck,
  type AuditFeed,
  type AuditFilters,
  type AuditPage,
  type AuditRange,
} from "../../auditUi.js";
import { formatRoute } from "../../router.js";
import type { AuditShape } from "../../types.js";
import { IconAlert, IconCheck, IconShield } from "../icons.js";
import { Badge, Button, EmptyState, ErrorState, Timestamp } from "../primitives.js";
import { DataTable, type DataColumn } from "../ui/DataTable.js";
import { Select } from "../ui/Select.js";
import { Drawer, Facts } from "./Drawer.js";

export interface AuditSource {
  query: (params: Record<string, string | number>) => Promise<AuditPage>;
  verify: () => Promise<AuditCheck>;
  /** Calls the listener for every new event until the returned function runs. */
  subscribe: (listener: (event: AuditShape) => void) => () => void;
  /** Changes each time the console reconnects, because events may have been missed. */
  epoch: number;
}

const PAGE_SIZE = 50;
const messageOf = (err: unknown): string =>
  err instanceof Error ? err.message : "The gateway did not say why.";
const events = (count: number): string => `${count.toLocaleString()} event${count === 1 ? "" : "s"}`;

const COLUMNS: ReadonlyArray<DataColumn<AuditShape>> = [
  {
    id: "outcome",
    header: "Outcome",
    width: "w-26 sm:w-36",
    cell: (event) => (
      <Badge tone={outcomeTone(event.outcome)}>{outcomeLabel(event.outcome)}</Badge>
    ),
  },
  {
    id: "event",
    header: "What happened",
    cell: (event) => (
      <>
        <span className="block text-vp-text">{describeAuditEvent(event)}</span>
        <span className="block font-mono text-xs text-vp-muted">
          {event.toolName}
          {event.code ? ` · ${event.code}` : ""}
        </span>
      </>
    ),
  },
  {
    id: "session",
    header: "Session",
    width: "w-44",
    wideOnly: true,
    cell: (event) => <span className="font-mono text-xs text-vp-muted">{event.sessionId}</span>,
  },
  {
    id: "time",
    header: "Time",
    width: "w-20 sm:w-40",
    cell: (event) => (
      <span className="text-xs text-vp-muted">
        <Timestamp value={event.timestamp} />
      </span>
    ),
  },
];

function ChainBanner({ source }: { source: AuditSource }) {
  const [check, setCheck] = useState<(AuditCheck & { at: string; since: number }) | null>(null);
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);

  async function verify(): Promise<void> {
    setChecking(true);
    try {
      const result = await source.verify();
      setCheck({ ...result, at: new Date().toISOString(), since: 0 });
      setError("");
    } catch (err: unknown) {
      setError(messageOf(err));
    } finally {
      setChecking(false);
    }
  }

  useEffect(() => void verify(), [source.epoch]);
  useEffect(
    () =>
      source.subscribe(() =>
        setCheck((prev) => (prev ? { ...prev, since: prev.since + 1 } : prev))
      ),
    [source.subscribe]
  );

  const state = error ? "unknown" : !check ? "checking" : check.ok ? "verified" : "broken";
  const tone = {
    unknown: "border-vp-warn/40 bg-vp-warn/10",
    checking: "border-vp-border",
    verified: "border-vp-verified/40 bg-vp-verified/10",
    broken: "border-vp-block/50 bg-vp-block/10",
  }[state];
  return (
    <div
      role={state === "broken" ? "alert" : "status"}
      data-audit-chain={state}
      className={`flex flex-wrap items-center justify-between gap-3 rounded-[10px] border px-4 py-3 ${tone}`}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span
          className={`mt-1 ${state === "verified" ? "text-vp-verified" : state === "broken" ? "text-vp-block" : "text-vp-muted"}`}
        >
          {state === "verified" ? <IconCheck /> : state === "broken" ? <IconAlert /> : <IconShield />}
        </span>
        <div className="min-w-0 text-sm">
          <p className="font-semibold text-vp-text">
            {state === "verified"
              ? `Verified · ${events(check!.count)}`
              : state === "broken"
                ? check!.brokenAt
                  ? `Verification failed at event #${check!.brokenAt}`
                  : "Verification failed"
                : state === "checking"
                  ? "Checking the audit log…"
                  : "The audit log could not be checked"}
          </p>
          <p className="break-words text-vp-muted">
            {state === "broken"
              ? "The log no longer matches its recorded hashes. Keep a copy of the workspace for investigation and don't rely on these events. "
              : state === "unknown"
                ? `${error} `
                : ""}
            {check ? (
              <>
                Last checked <Timestamp value={check.at} />
                {check.since > 0 ? `, ${events(check.since)} since` : ""}.
              </>
            ) : null}
          </p>
        </div>
      </div>
      <Button size="sm" disabled={checking} onClick={() => void verify()}>
        <IconShield className="h-3.5 w-3.5" /> {checking ? "Checking…" : "Re-verify chain"}
      </Button>
    </div>
  );
}

function EventDrawer({ event, onClose }: { event: AuditShape; onClose: () => void }) {
  const reason = parseAuditReason(event.reason);
  const session = linkedSessionId(event);
  const approval = approvalIdOf(event);
  const aboutApproval = approval !== null || event.code?.startsWith("APPROVAL_");
  const link = "vp-button-ghost inline-flex items-center rounded-md px-3 py-2 text-sm font-medium";
  return (
    <Drawer title={`Audit event #${event.id}`} onClose={onClose}>
      <div data-audit-detail={event.id} className="space-y-5">
        <div className="space-y-2">
          <Badge tone={outcomeTone(event.outcome)}>{outcomeLabel(event.outcome)}</Badge>
          <p className="text-base text-vp-text">{describeAuditEvent(event)}</p>
        </div>
        {session || aboutApproval ? (
          <div className="flex flex-wrap gap-2">
            {session ? (
              <a
                className={link}
                href={formatRoute({ area: "chat", view: "conversation", sessionId: session })}
              >
                Open session
              </a>
            ) : null}
            {aboutApproval ? (
              <a className={link} href={formatRoute({ area: "activity", view: "approvals" })}>
                Open approvals
              </a>
            ) : null}
          </div>
        ) : null}
        <section>
          <h3 className="mb-2 font-semibold">Recorded reason</h3>
          {reason.text ? <p className="[overflow-wrap:anywhere]">{reason.text}</p> : null}
          {reason.fields.length > 0 ? (
            <Facts
              rows={reason.fields.map((field) => ({
                label: field.name,
                value: field.value,
                mono: true,
              }))}
            />
          ) : null}
          {event.reason ? null : <p className="text-vp-muted">None was recorded.</p>}
        </section>
        <section>
          <h3 className="mb-2 font-semibold">Details</h3>
          <Facts
            rows={[
              {
                label: "Time",
                value: (
                  <>
                    <Timestamp value={event.timestamp} />{" "}
                    <span className="font-mono text-xs text-vp-muted">{event.timestamp}</span>
                  </>
                ),
              },
              { label: "Tool", value: event.toolName, mono: true },
              { label: "Code", value: event.code ?? "None", mono: true },
              { label: "Decided by (hook)", value: event.hookId, mono: true },
              { label: "Session", value: event.sessionId, mono: true },
              { label: "Agent", value: event.agentId, mono: true },
              ...(approval ? [{ label: "Approval", value: approval, mono: true }] : []),
            ]}
          />
        </section>
        <section>
          <h3 className="mb-2 font-semibold">Hash chain</h3>
          <Facts
            rows={[
              { label: "Previous entry hash", value: event.prevHash, mono: true },
              { label: "Entry hash", value: event.entryHash, mono: true },
              { label: "Evidence SHA-256", value: event.evidenceSha256 ?? "None", mono: true },
            ]}
          />
        </section>
      </div>
    </Drawer>
  );
}

function FilterText({
  label,
  value,
  placeholder,
  onChange,
}: {
  label: string;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-vp-muted">
        {label}
      </label>
      <input
        id={id}
        type="text"
        spellCheck={false}
        autoComplete="off"
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        className="vp-control h-10 w-full rounded-md px-3 text-sm"
      />
    </div>
  );
}

function download(name: string, type: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

export function AuditExplorer({ source }: { source: AuditSource }) {
  const [draft, setDraft] = useState<AuditFilters>(NO_AUDIT_FILTERS);
  /** The filters behind the events on screen, with a time range fixed when they were applied. */
  const [applied, setApplied] = useState(() => ({
    filters: NO_AUDIT_FILTERS,
    params: auditQueryParams(NO_AUDIT_FILTERS),
  }));
  const [feed, setFeed] = useState<AuditFeed | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<AuditShape | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);
  /** Counts first-page requests, so an answer for old filters is dropped. */
  const request = useRef(0);
  const loadedEpoch = useRef(source.epoch);

  const atTop = (): boolean => (scroller.current?.scrollTop ?? 0) < 8;

  async function run(
    params: Record<string, string | number>,
    apply: (page: AuditPage) => void
  ): Promise<void> {
    const current = ++request.current;
    setLoading(true);
    try {
      const page = await source.query({ ...applied.params, ...params, limit: PAGE_SIZE });
      if (request.current !== current) return;
      apply(page);
      setError("");
    } catch (err: unknown) {
      if (request.current === current) setError(messageOf(err));
    } finally {
      if (request.current === current) setLoading(false);
    }
  }

  const reload = () =>
    run({}, (page) => {
      setFeed(feedFromPage(page));
      scroller.current?.scrollTo({ top: 0 });
    });

  useEffect(() => void reload(), [applied]);

  useEffect(() => {
    if (loadedEpoch.current === source.epoch) return;
    loadedEpoch.current = source.epoch;
    void run({}, (page) =>
      setFeed((prev) => (prev ? catchUp(prev, page, atTop()) : feedFromPage(page)))
    );
  }, [source.epoch]);

  // Typing settles before it is sent.
  useEffect(() => {
    if (draft === applied.filters) return;
    const timer = window.setTimeout(
      () => setApplied({ filters: draft, params: auditQueryParams(draft) }),
      250
    );
    return () => window.clearTimeout(timer);
  }, [draft, applied]);

  useEffect(
    () =>
      source.subscribe((event) => {
        if (!matchesAuditFilters(event, applied.filters)) return;
        const top = atTop();
        setFeed((prev) => prev && addLive(prev, event, top));
      }),
    [source.subscribe, applied]
  );

  const change = (patch: Partial<AuditFilters>) => setDraft((prev) => ({ ...prev, ...patch }));
  const shown = feed?.events ?? [];
  const pending = feed?.pending.length ?? 0;
  const filtered = hasAuditFilters(applied.filters);
  const fileName = `vanta-audit-${new Date().toISOString().slice(0, 10)}`;

  return (
    <div className="space-y-4">
      <ChainBanner source={source} />

      <div
        role="search"
        aria-label="Filter audit events"
        className="grid grid-cols-2 gap-3 lg:grid-cols-5"
      >
        <Select
          label="Outcome"
          value={draft.outcome}
          options={OUTCOME_OPTIONS}
          onChange={(outcome) => change({ outcome })}
        />
        <FilterText
          label="Tool"
          value={draft.tool}
          placeholder="Any part of a name"
          onChange={(tool) => change({ tool })}
        />
        <FilterText
          label="Session"
          value={draft.session}
          placeholder="Full session ID"
          onChange={(session) => change({ session })}
        />
        <Select
          label="Time range"
          value={draft.range}
          options={RANGE_OPTIONS}
          onChange={(range) => change({ range: range as AuditRange })}
        />
        <div className="col-span-2 lg:col-span-1">
          <FilterText
            label="Search"
            value={draft.search}
            placeholder="Reason, code, agent…"
            onChange={(search) => change({ search })}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" data-audit-count className="text-sm text-vp-muted">
          {feed
            ? `Showing ${shown.length.toLocaleString()} of ${feed.total.toLocaleString()} ${filtered ? "matching " : ""}events`
            : ""}
        </p>
        <div className="flex flex-wrap gap-2">
          {hasAuditFilters(draft) ? (
            <Button size="sm" onClick={() => setDraft(NO_AUDIT_FILTERS)}>
              Clear filters
            </Button>
          ) : null}
          <Button
            size="sm"
            disabled={shown.length === 0}
            title="Exports the events loaded below"
            onClick={() =>
              download(`${fileName}.json`, "application/json", JSON.stringify(shown, null, 2))
            }
          >
            Export JSON
          </Button>
          <Button
            size="sm"
            disabled={shown.length === 0}
            title="Exports the events loaded below"
            onClick={() => download(`${fileName}.csv`, "text/csv", auditCsv(shown))}
          >
            Export CSV
          </Button>
        </div>
      </div>

      {error ? (
        <ErrorState
          title="Couldn't load audit events"
          detail={error}
          onRetry={() => void reload()}
        />
      ) : null}

      <div className="relative">
        {pending > 0 ? (
          <button
            type="button"
            data-audit-pending={pending}
            onClick={() => {
              setFeed((prev) => prev && showPending(prev));
              scroller.current?.scrollTo({ top: 0 });
            }}
            className="vp-button-primary absolute top-11 left-1/2 z-[2] -translate-x-1/2 cursor-pointer rounded-full px-4 py-1.5 text-xs font-semibold whitespace-nowrap shadow-vp-raised"
          >
            {pending} new event{pending === 1 ? "" : "s"} — jump to top
          </button>
        ) : null}
        <div
          ref={scroller}
          data-audit-scroll
          onScroll={() => {
            // Scrolling back up by hand counts as asking for the new events.
            if (pending > 0 && atTop()) setFeed((prev) => prev && showPending(prev));
          }}
          className="vp-scroll max-h-[max(24rem,60vh)] overflow-y-auto rounded-[10px] border border-vp-border"
        >
          <DataTable
            label="Audit events"
            columns={COLUMNS}
            rows={shown}
            rowKey={(event) => String(event.id)}
            selectedKey={selected ? String(selected.id) : null}
            onSelect={setSelected}
            loading={loading}
            compact
            empty={
              error ? null : (
                <EmptyState title={filtered ? "No matching events" : "No audit events recorded yet"}>
                  {filtered
                    ? "Change or clear the filters to see more."
                    : "Every policy decision, tool call and approval appears here as it happens."}
                </EmptyState>
              )
            }
          />
          {feed && feed.nextCursor !== null ? (
            <div className="flex justify-center p-3">
              <Button
                size="sm"
                disabled={loading}
                onClick={() =>
                  void run({ cursor: feed.nextCursor! }, (page) =>
                    setFeed((prev) => prev && addOlder(prev, page))
                  )
                }
              >
                {loading ? "Loading…" : "Load older events"}
              </Button>
            </div>
          ) : null}
        </div>
      </div>
      {selected ? <EventDrawer event={selected} onClose={() => setSelected(null)} /> : null}
    </div>
  );
}
