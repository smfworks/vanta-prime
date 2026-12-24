import { it, expect, vi } from "vitest";
import { storedDraft } from "../chatDrafts.js";
import { threadKey } from "../chatStore.js";
it("restores only the installation, bot and session that wrote a draft", () => {
  const map = new Map();
  vi.stubGlobal("localStorage", {
    getItem: map.get.bind(map),
    setItem: map.set.bind(map),
    removeItem: map.delete.bind(map),
  });
  try {
    const key = threadKey("a", "s");
    storedDraft("one", key, "draft");
    expect(storedDraft("one", key)).toBe("draft");
    expect(storedDraft("two", key)).toBe("");
    expect(storedDraft("one", threadKey("b", "s"))).toBe("");
    expect(storedDraft("one", threadKey("a", "t"))).toBe("");
    storedDraft("one", key, "");
    expect(storedDraft("one", key)).toBe("");
  } finally {
    vi.unstubAllGlobals();
  }
});

import { draftEnabled, managedDraft } from "../chatDrafts.js";
import { submissionId } from "../sessionMemory.js";
it("restores attachment references, honors opt-out and reuses pending submissions", () => {
  const map = new Map();
  const storage = {
    getItem: map.get.bind(map),
    setItem: map.set.bind(map),
    removeItem: map.delete.bind(map),
  };
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("sessionStorage", storage);
  try {
    const files = [{ name: "notes.md", assetId: "file" }];
    managedDraft("one", "key", files);
    expect(managedDraft("one", "key")).toEqual(files);
    expect(managedDraft("two", "key")).toEqual([]);
    draftEnabled("one", "key", false);
    expect(managedDraft("one", "key")).toEqual([]);
    const nonce = submissionId("one", "key", "prompt");
    expect(submissionId("one", "key", "prompt")).toBe(nonce);
    submissionId("one", "key", "", true);
    expect(submissionId("one", "key", "prompt")).not.toBe(nonce);
  } finally {
    vi.unstubAllGlobals();
  }
});
