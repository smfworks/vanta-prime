import { it, expect } from "vitest";
import Database from "better-sqlite3";
import { SessionOwnership } from "@vanta-prime/memory";
import { chatParts } from "../botChat.js";
import { attachment } from "../botAttachments.js";
it("denies another bot or session even with a valid asset id", () => {
  const db = new Database(":memory:");
  try {
    const a = new SessionOwnership(db, "alpha"),
      b = new SessionOwnership(db, "beta");
    const session = a.create().sessionId;
    const item = a.attach(session, "attachment", "document");
    expect(chatParts(a, session, "read", [item]).userPrompt).toContain("document");
    expect(() => chatParts(b, session, "read", [item])).toThrow();
    expect(() => chatParts(a, a.create().sessionId, "read", [item])).toThrow();
  } finally {
    db.close();
  }
});
it("rejects invalid image signatures, binary text and oversized files", () => {
  for (const body of [
    "data:image/png;base64,AAAA",
    "data:image/svg+xml,abc",
    "x\0",
    "x".repeat(180001),
  ])
    expect(() => attachment(body)).toThrow();
  expect(() => attachment("x", "x.exe")).toThrow();
});
it("keeps image bytes out of prompt text and scopes durable artifact references", () => {
  const db = new Database(":memory:");
  try {
    const owner = new SessionOwnership(db, "alpha");
    const session = owner.create().sessionId;
    const content =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFAAH/VscvDQAAAABJRU5ErkJggg==";
    const item = owner.attach(session, "attachment", content);
    const parts = chatParts(owner, session, "describe", [item]);
    expect(parts.userPrompt).toBe("describe");
    expect(parts.userParts?.at(-1)).toMatchObject({ type: "image", mimeType: "image/png" });
    const output = owner.output(session, "run", "notes", { promptTokens: 10 });
    expect(owner.outputs(session).get("run")?.artifactId).toBe(output.assetId);
    expect(owner.outputs(owner.create().sessionId).size).toBe(0);
  } finally {
    db.close();
  }
});
