import { describe, expect, it } from "vitest";
import {
  NO_AUDIT_FILTERS,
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
  parseAuditReason,
  showPending,
  type AuditPage,
} from "../auditUi.js";
import type { AuditShape } from "../types.js";

const event = (id: number, patch: Partial<AuditShape> = {}): AuditShape => ({
  id,
  timestamp: "2026-01-01T00:00:00.000Z",
  toolName: "fs_read",
  hookId: "capability",
  outcome: "allow",
  sessionId: "sess_1",
  agentId: "operator",
  prevHash: "p",
  entryHash: "e",
  ...patch,
});
const page = (ids: number[], hasMore = false): AuditPage => ({
  events: ids.map((id) => event(id)),
  total: 100,
  hasMore,
  nextCursor: hasMore ? ids.at(-1)! : null,
});
const ids = (events: AuditShape[]) => events.map((row) => row.id);

describe("audit filters", () => {
  it("sends only the filters that are set", () => {
    expect(auditQueryParams(NO_AUDIT_FILTERS)).toEqual({});
    expect(hasAuditFilters({ ...NO_AUDIT_FILTERS, tool: "  " })).toBe(false);
    expect(
      auditQueryParams(
        { outcome: "block", tool: " fs_ ", session: "s1", range: "24h", search: "x" },
        Date.parse("2026-01-02T00:00:00Z")
      )
    ).toEqual({
      outcome: "block",
      toolName: "fs_",
      sessionId: "s1",
      search: "x",
      since: "2026-01-01T00:00:00.000Z",
    });
  });

  it("applies the server's rules to live events", () => {
    const row = event(1, { toolName: "fs_write", outcome: "block", code: "DENIED" });
    const matches = (patch: object) => matchesAuditFilters(row, { ...NO_AUDIT_FILTERS, ...patch });
    expect(matches({})).toBe(true);
    expect(matches({ outcome: "block", tool: "WRITE", session: "sess_1", search: "deni" })).toBe(true);
    expect(matches({ outcome: "allow" })).toBe(false);
    expect(matches({ session: "sess" })).toBe(false);
    expect(matches({ search: "nothing" })).toBe(false);
  });
});

describe("audit feed", () => {
  it("prepends at the top and holds events back while scrolled", () => {
    let feed = feedFromPage(page([5, 4], true));
    feed = addLive(feed, event(6), true);
    expect(ids(feed.events)).toEqual([6, 5, 4]);
    feed = addLive(addLive(feed, event(7), false), event(8), false);
    expect(ids(feed.events)).toEqual([6, 5, 4]);
    expect(ids(feed.pending)).toEqual([8, 7]);
    expect(feed.total).toBe(103);
    // Once events wait, later ones queue too, so the order never breaks.
    feed = addLive(feed, event(9), true);
    feed = addOlder(feed, page([4, 3, 2]));
    expect(ids(showPending(feed).events)).toEqual([9, 8, 7, 6, 5, 4, 3, 2]);
    expect(addLive(feed, event(8), true)).toBe(feed);
  });

  it("joins what was missed offline, or starts again when there is a gap", () => {
    const feed = feedFromPage(page([5, 4], true));
    expect(ids(catchUp(feed, page([7, 6, 5], true), true).events)).toEqual([7, 6, 5, 4]);
    expect(ids(catchUp(feed, page([7, 6, 5], true), false).pending)).toEqual([7, 6]);
    expect(ids(catchUp(feed, page([20, 19], true), false).events)).toEqual([20, 19]);
  });

  it("drops the oldest events when it grows too long, and can load them again", () => {
    let feed = feedFromPage(page([1]));
    for (let id = 2; id <= 1_005; id += 1) feed = addLive(feed, event(id), true);
    expect(feed.events).toHaveLength(1_000);
    expect(feed.nextCursor).toBe(6);
  });
});

describe("audit event details", () => {
  it("describes events in plain words", () => {
    expect(describeAuditEvent(event(1))).toBe("fs_read was allowed.");
    expect(describeAuditEvent(event(1, { outcome: "block", code: "NEW_CODE" }))).toBe(
      "fs_read was blocked."
    );
    expect(describeAuditEvent(event(1, { code: "APPROVAL_DENIED", outcome: "block" }))).toBe(
      "A request to use fs_read was denied."
    );
  });

  it("splits a JSON reason into fields and leaves other text alone", () => {
    expect(parseAuditReason('{"path":"a.txt","count":2}').fields).toEqual([
      { name: "path", value: "a.txt" },
      { name: "count", value: "2" },
    ]);
    expect(parseAuditReason("{broken")).toEqual({ text: "{broken", fields: [] });
    expect(parseAuditReason(undefined)).toEqual({ text: "", fields: [] });
  });

  it("links only to real sessions and approvals", () => {
    expect(linkedSessionId(event(1))).toBe("sess_1");
    expect(linkedSessionId(event(1, { sessionId: "gateway" }))).toBeNull();
    expect(linkedSessionId(event(1, { sessionId: "../x" }))).toBeNull();
    expect(approvalIdOf(event(1, { reason: "for apr_0123456789abcdef now" }))).toBe(
      "apr_0123456789abcdef"
    );
    expect(approvalIdOf(event(1, { reason: "apr_no" }))).toBeNull();
  });

  it("exports CSV that a spreadsheet will not run", () => {
    const csv = auditCsv([event(1, { reason: '=HYPERLINK("x")', code: "a,b" })]);
    expect(csv.split("\r\n")).toHaveLength(3);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).toContain('"a,b"');
  });
});
