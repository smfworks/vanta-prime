import { describe, expect, it } from "vitest";
import { CONSOLE_AREAS } from "../consoleNav.js";
import { areaHref, capabilityHref, formatRoute, parseRoute } from "../router.js";

describe("hash router", () => {
  it("opens Chat by default and for unknown areas", () => {
    for (const hash of ["", "#", "#/", "#/nowhere", "#audit"]) {
      expect(parseRoute(hash)).toEqual({ area: "chat", view: "conversation" });
    }
  });

  it("round-trips every view", () => {
    for (const area of CONSOLE_AREAS) {
      for (const view of area.views) {
        const route = { area: area.id, view: view.id };
        expect(parseRoute(formatRoute(route))).toEqual(route);
      }
    }
    expect(formatRoute({ area: "activity", view: "audit" })).toBe("#/activity/audit");
  });

  it("falls back to the first view of an area", () => {
    expect(parseRoute("#/activity").view).toBe("approvals");
    expect(parseRoute("#/automate/unknown").view).toBe("schedules");
    // A view only resolves inside its own area.
    expect(parseRoute("#/library/audit").view).toBe("sources");
  });

  it("keeps links to the old Agents address working", () => {
    expect(parseRoute("#/library/agents")).toEqual({ area: "settings", view: "agents" });
  });

  it("carries a valid session id and drops an unsafe one", () => {
    expect(parseRoute("#/chat/sess_01ab").sessionId).toBe("sess_01ab");
    const scoped = { area: "chat", view: "conversation", sessionId: "agent:one.two" } as const;
    expect(parseRoute(formatRoute(scoped))).toEqual(scoped);
    for (const bad of ["a..b", "%2Fetc", "%", "-lead", "x".repeat(200)]) {
      expect(parseRoute(`#/chat/${bad}`).sessionId).toBeUndefined();
    }
  });

  it("links to one capability control and ignores an unsafe key", () => {
    const href = capabilityHref("shell.localExec");
    expect(href).toBe("#/settings/capabilities/shell.localExec");
    expect(parseRoute(href)).toEqual({
      area: "settings",
      view: "capabilities",
      capability: "shell.localExec",
    });
    for (const bad of ["shell", "a.b.c", "%22%5D", "../x"]) {
      expect(parseRoute(`#/settings/capabilities/${bad}`).capability).toBeUndefined();
    }
    expect(parseRoute("#/settings/providers/shell.localExec").capability).toBeUndefined();
  });

  it("links areas to their default view and Chat to the open session", () => {
    expect(areaHref("settings")).toBe("#/settings/capabilities");
    expect(areaHref("chat", "sess_1")).toBe("#/chat/sess_1");
    expect(areaHref("library", "sess_1")).toBe("#/library/sources");
  });
});

it("round trips fleet and workspace hashes", () => {
  for (const h of ["#/fleet", "#/bots/alpha", "#/bots/alpha/memory", "#/bots/alpha/chat/one"])
    expect(formatRoute(parseRoute(h))).toBe(h);
});
