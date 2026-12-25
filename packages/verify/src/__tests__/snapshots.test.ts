import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuditLog } from "@vanta-prime/policy";
import {
  SnapshotStore,
  restoreSnapshot,
  restoreWorkspaceCheckpoint,
} from "../index.js";

let workspace: string;
let audit: AuditLog;
let store: SnapshotStore;

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-snapshots-"));
  audit = new AuditLog(path.join(workspace, "audit.db"));
  store = new SnapshotStore({ workspaceRoot: workspace, auditLog: audit });
});

afterEach(() => {
  audit.close();
  fs.rmSync(workspace, { recursive: true, force: true });
});

describe("SnapshotStore", () => {
  it("records content-addressed 0600 blobs and lists newest first across restarts", () => {
    fs.writeFileSync(path.join(workspace, "notes.txt"), "before");
    const first = store.takeSnapshot({
      path: "notes.txt",
      beforeContent: "before",
      afterContent: "after",
      sessionId: "s1",
      agentId: "primary",
      toolName: "fs_write",
      proposalId: "p1",
    });
    const second = store.takeSnapshot({
      path: "notes.txt",
      beforeContent: "after",
      afterContent: "later",
      sessionId: "s1",
      agentId: "primary",
      toolName: "fs_write",
      proposalId: "p2",
    });

    const blob = path.join(workspace, "snapshots", first.beforeSha256!);
    expect(fs.existsSync(blob)).toBe(true);
    if (process.platform !== "win32") {
      expect(fs.statSync(blob).mode & 0o777).toBe(0o600);
      expect(fs.statSync(path.join(workspace, "snapshots")).mode & 0o777).toBe(0o700);
    }

    const restarted = new SnapshotStore({ workspaceRoot: workspace, auditLog: audit });
    expect(restarted.listSnapshots().map((item) => item.id)).toEqual([
      second.id,
      first.id,
    ]);
    expect(restarted.getSnapshot(first.id)?.path).toBe("notes.txt");
    expect(audit.tail(10).some((event) => event.code === "SNAPSHOT_TAKEN")).toBe(true);
  });

  it("restores byte-identical before-content and deletes files created by the snapshot", async () => {
    const target = path.join(workspace, "notes.txt");
    fs.writeFileSync(target, "original-bytes");
    const updated = store.takeSnapshot({
      path: "notes.txt",
      beforeContent: "original-bytes",
      afterContent: "changed",
      sessionId: "s1",
      agentId: "operator",
      toolName: "fs_write",
    });
    fs.writeFileSync(target, "changed");

    const restored = await restoreSnapshot(updated.id, {
      workspaceRoot: workspace,
      auditLog: audit,
      sessionId: "s1",
      agentId: "operator",
    });
    expect(restored).toMatchObject({ restored: true, path: "notes.txt" });
    expect(fs.readFileSync(target, "utf8")).toBe("original-bytes");
    expect(audit.tail(10).some((event) => event.code === "ROLLBACK_APPLIED")).toBe(true);

    const createdPath = path.join(workspace, "fresh.txt");
    fs.writeFileSync(createdPath, "new-file");
    const created = store.takeSnapshot({
      path: "fresh.txt",
      beforeContent: null,
      afterContent: "new-file",
      sessionId: "s1",
      agentId: "operator",
      toolName: "fs_write",
    });
    const removed = await restoreSnapshot(created.id, {
      workspaceRoot: workspace,
      auditLog: audit,
      sessionId: "s1",
      agentId: "operator",
    });
    expect(removed.restored).toBe(true);
    expect(fs.existsSync(createdPath)).toBe(false);
  });

  it("refuses restore when a snapshot blob or audit row is tampered", async () => {
    const target = path.join(workspace, "notes.txt");
    fs.writeFileSync(target, "safe");
    const snapshot = store.takeSnapshot({
      path: "notes.txt",
      beforeContent: "safe",
      afterContent: "unsafe",
      sessionId: "s1",
      agentId: "operator",
      toolName: "fs_write",
    });
    fs.writeFileSync(target, "unsafe");

    const blob = path.join(workspace, "snapshots", snapshot.beforeSha256!);
    fs.writeFileSync(blob, "tampered");
    const blobRefusal = await restoreSnapshot(snapshot.id, {
      workspaceRoot: workspace,
      auditLog: audit,
      sessionId: "s1",
      agentId: "operator",
    });
    expect(blobRefusal).toMatchObject({
      restored: false,
      code: "ROLLBACK_REFUSED_INTEGRITY",
    });
    expect(fs.readFileSync(target, "utf8")).toBe("unsafe");

    fs.writeFileSync(blob, "safe");
    const db = new Database(path.join(workspace, "audit.db"));
    db.prepare("UPDATE audit_events SET reason = 'tampered' WHERE code = 'SNAPSHOT_TAKEN'").run();
    db.close();

    const chainRefusal = await restoreSnapshot(snapshot.id, {
      workspaceRoot: workspace,
      auditLog: audit,
      sessionId: "s1",
      agentId: "operator",
    });
    expect(chainRefusal).toMatchObject({
      restored: false,
      code: "ROLLBACK_REFUSED_INTEGRITY",
    });
    expect(fs.readFileSync(target, "utf8")).toBe("unsafe");
    expect(
      audit.tail(20).some((event) => event.code === "ROLLBACK_REFUSED_INTEGRITY")
    ).toBe(true);
  });

  it("captures a workspace checkpoint and restores pre-round files while skipping internals", async () => {
    fs.writeFileSync(path.join(workspace, "note.txt"), "before-round-2\n");
    fs.mkdirSync(path.join(workspace, "node_modules", "pkg"), { recursive: true });
    fs.writeFileSync(path.join(workspace, "node_modules", "pkg", "index.js"), "skip-me");
    fs.mkdirSync(path.join(workspace, ".git"), { recursive: true });
    fs.writeFileSync(path.join(workspace, ".git", "HEAD"), "ref: refs/heads/main\n");
    fs.mkdirSync(path.join(workspace, "persistent"), { recursive: true });
    fs.writeFileSync(path.join(workspace, "persistent", "sess.json"), "{}\n");

    const checkpoint = store.takeWorkspaceCheckpoint({
      sessionId: "s1",
      agentId: "persistent",
      label: "pre-round-2",
    });
    expect(checkpoint.filesCaptured).toBeGreaterThanOrEqual(1);
    expect(store.listSnapshots()).toHaveLength(0);
    expect(store.getWorkspaceCheckpoint(checkpoint.id)?.id).toBe(checkpoint.id);

    fs.writeFileSync(path.join(workspace, "note.txt"), "after-round-2\n");
    fs.writeFileSync(path.join(workspace, "created-later.txt"), "new\n");

    const restored = await restoreWorkspaceCheckpoint(checkpoint.id, {
      workspaceRoot: workspace,
      auditLog: audit,
      sessionId: "s1",
      agentId: "operator",
    });
    expect(restored.restored).toBe(true);
    expect(fs.readFileSync(path.join(workspace, "note.txt"), "utf8")).toBe("before-round-2\n");
    expect(fs.existsSync(path.join(workspace, "created-later.txt"))).toBe(false);
    expect(fs.readFileSync(path.join(workspace, "node_modules", "pkg", "index.js"), "utf8")).toBe(
      "skip-me"
    );
    expect(fs.readFileSync(path.join(workspace, "persistent", "sess.json"), "utf8")).toBe("{}\n");
  });

  it("does not capture or restore live audit anchors or sqlite sidecar files", async () => {
    fs.writeFileSync(path.join(workspace, "note.txt"), "before-round-2\n");
    audit.append({
      sessionId: "s1",
      agentId: "persistent",
      toolName: "fs_write",
      hookId: "test",
      outcome: "allow",
      code: "SEED",
    });
    const anchorPath = path.join(workspace, "audit.db.anchor.json");
    expect(fs.existsSync(anchorPath)).toBe(true);
    fs.mkdirSync(path.join(workspace, "workflows"), { recursive: true });
    fs.writeFileSync(path.join(workspace, "workflows", "runs.sqlite"), "sqlite-before");
    fs.writeFileSync(path.join(workspace, "workflows", "runs.sqlite-wal"), "wal-before");
    fs.writeFileSync(path.join(workspace, "workflows", "runs.sqlite-shm"), "shm-before");
    fs.writeFileSync(path.join(workspace, "notes.db"), "user-db-before");
    fs.writeFileSync(path.join(workspace, "user.checkpoint.json"), '{"rev":1}\n');

    const checkpoint = store.takeWorkspaceCheckpoint({
      sessionId: "s1",
      agentId: "persistent",
      label: "pre-round-1",
    });
    const captured = store.getWorkspaceCheckpoint(checkpoint.id)?.files.map((file) => file.path) ?? [];
    expect(captured).toContain("note.txt");
    expect(captured).not.toContain("audit.db.anchor.json");
    expect(captured).not.toContain("audit.db.checkpoint.json");
    expect(captured).not.toContain("workflows/runs.sqlite");
    expect(captured).not.toContain("workflows/runs.sqlite-wal");
    expect(captured).not.toContain("workflows/runs.sqlite-shm");
    expect(captured).toContain("notes.db");
    expect(captured).toContain("user.checkpoint.json");

    fs.writeFileSync(path.join(workspace, "note.txt"), "after-round-2\n");
    fs.writeFileSync(path.join(workspace, "notes.db"), "user-db-after");
    fs.writeFileSync(path.join(workspace, "user.checkpoint.json"), '{"rev":2}\n');
    fs.writeFileSync(path.join(workspace, "workflows", "runs.sqlite"), "sqlite-live");
    fs.writeFileSync(path.join(workspace, "workflows", "runs.sqlite-wal"), "wal-live");
    fs.writeFileSync(path.join(workspace, "workflows", "runs.sqlite-shm"), "shm-live");
    audit.append({
      sessionId: "s1",
      agentId: "persistent",
      toolName: "fs_write",
      hookId: "test",
      outcome: "allow",
      code: "AFTER_CHECKPOINT",
    });
    const liveAnchor = fs.readFileSync(anchorPath, "utf8");

    const restored = await restoreWorkspaceCheckpoint(checkpoint.id, {
      workspaceRoot: workspace,
      auditLog: audit,
      sessionId: "s1",
      agentId: "operator",
    });
    expect(restored.restored).toBe(true);
    expect(fs.readFileSync(path.join(workspace, "note.txt"), "utf8")).toBe("before-round-2\n");
    expect(audit.verifyChain().ok).toBe(true);
    expect(JSON.parse(fs.readFileSync(anchorPath, "utf8")).rowCount).toBeGreaterThan(
      JSON.parse(liveAnchor).rowCount
    );
    expect(fs.readFileSync(path.join(workspace, "workflows", "runs.sqlite"), "utf8")).toBe(
      "sqlite-live"
    );
    expect(fs.readFileSync(path.join(workspace, "workflows", "runs.sqlite-wal"), "utf8")).toBe(
      "wal-live"
    );
    expect(fs.readFileSync(path.join(workspace, "workflows", "runs.sqlite-shm"), "utf8")).toBe(
      "shm-live"
    );
    expect(fs.readFileSync(path.join(workspace, "notes.db"), "utf8")).toBe("user-db-before");
    expect(fs.readFileSync(path.join(workspace, "user.checkpoint.json"), "utf8")).toBe('{"rev":1}\n');
  });
});
