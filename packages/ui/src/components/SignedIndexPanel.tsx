import { useState, type ReactNode } from "react";
import {
  explainImportProblem,
  keyStatusLabel,
  shortDigest,
  type ImportProblem,
  type ImportedSkillView,
  type IndexVerificationView,
  type SkillImportReportView,
  type TrustedIndexKeyView,
  type VerifiedIndexView,
} from "../phase7Ui.js";
import { IconAlert, IconRefresh } from "./icons.js";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  StatusBadge,
  Tabs,
  TextArea,
  TextField,
  Timestamp,
  listItemClass,
  type ConfirmRequest,
} from "./primitives.js";

const TABS = [
  { id: "keys", label: "Trusted keys" },
  { id: "import", label: "Verify & import" },
  { id: "skills", label: "Imported skills" },
] as const;

type IndexTab = (typeof TABS)[number]["id"];

export interface SignedIndexActions {
  request: <T>(method: string, params: Record<string, unknown>) => Promise<T>;
  confirm: (request: ConfirmRequest) => void;
  notify: (kind: "success" | "error", message: string) => void;
  /** Called after anything that changes keys, verification or installed skills. */
  onChanged: () => void;
}

const messageOf = (err: unknown): string =>
  err instanceof Error ? err.message : "The gateway did not say why.";

function Problem({ problem, children }: { problem: ImportProblem; children?: ReactNode }) {
  return (
    <div
      role="alert"
      data-import-problem={problem.code || "unknown"}
      className="flex items-start gap-3 rounded-[10px] border border-vp-block/40 bg-vp-block/10 px-4 py-3 text-sm"
    >
      <span className="mt-1 text-vp-block">
        <IconAlert />
      </span>
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <p className="font-semibold">{problem.title}</p>
        <p className="text-vp-muted">{problem.help}</p>
        {children}
        {problem.code ? (
          <p className="mt-1 font-mono text-xs text-vp-muted">{problem.code}</p>
        ) : null}
      </div>
    </div>
  );
}

function KeysTab({ keys, actions }: { keys: TrustedIndexKeyView[]; actions: SignedIndexActions }) {
  const [keyId, setKeyId] = useState("");
  const [pem, setPem] = useState("");
  const [error, setError] = useState("");

  async function addKey(): Promise<void> {
    setError("");
    try {
      await actions.request("index.keys.add", { keyId: keyId.trim(), publicKeyPem: pem });
      actions.notify("success", `Key ${keyId.trim()} is now trusted.`);
      setKeyId("");
      setPem("");
      actions.onChanged();
    } catch (err: unknown) {
      setError(messageOf(err));
    }
  }

  async function revokeKey(id: string): Promise<void> {
    try {
      await actions.request("index.keys.revoke", { keyId: id });
      actions.notify("success", `Key ${id} is revoked.`);
      actions.onChanged();
    } catch (err: unknown) {
      actions.notify("error", messageOf(err));
    }
  }

  return (
    <div className="space-y-5">
      {keys.length === 0 ? (
        <EmptyState title="No trusted keys">
          Add a publisher&apos;s public key before importing their skills.
        </EmptyState>
      ) : (
        <ul className="space-y-3">
          {keys.map((key) => (
            <li
              key={key.keyId}
              data-index-key={key.keyId}
              className={`${listItemClass()} flex flex-wrap items-center justify-between gap-3`}
            >
              <div>
                <p className="flex flex-wrap items-center gap-2 font-mono text-sm">
                  {key.keyId}
                  <StatusBadge
                    status={keyStatusLabel(key.revoked)}
                    tone={key.revoked ? "block" : "verified"}
                  />
                </p>
                <p className="mt-1 text-xs text-vp-muted">
                  Added <Timestamp value={key.addedAt} />
                </p>
              </div>
              {key.revoked ? null : (
                <Button
                  size="sm"
                  variant="danger"
                  aria-label={`Revoke ${key.keyId}`}
                  onClick={() =>
                    actions.confirm({
                      title: "Revoke this key?",
                      body: `Indexes signed with ${key.keyId} are refused from now on. Skills you already imported stay installed.`,
                      confirmLabel: "Revoke key",
                      onConfirm: () => void revokeKey(key.keyId),
                    })
                  }
                >
                  Revoke
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <form
        className="space-y-3 rounded-[10px] border border-vp-border p-4"
        onSubmit={(event) => {
          event.preventDefault();
          actions.confirm({
            title: "Trust this key?",
            body: `Skills signed with ${keyId.trim()} can then be imported. Only trust a key you received from the publisher directly.`,
            confirmLabel: "Trust key",
            tone: "primary",
            onConfirm: () => void addKey(),
          });
        }}
      >
        <h3 className="text-sm font-semibold">Trust a publisher&apos;s key</h3>
        <TextField
          label="Key ID"
          mono
          value={keyId}
          onChange={setKeyId}
          placeholder="publisher-1"
        />
        <TextArea
          label="Public key (PEM)"
          mono
          rows={4}
          value={pem}
          onChange={setPem}
          error={error || undefined}
          placeholder="-----BEGIN PUBLIC KEY-----"
        />
        <Button type="submit" variant="primary" disabled={!keyId.trim() || !pem.trim()}>
          Trust key
        </Button>
      </form>
    </div>
  );
}

function ImportReport({ report }: { report: SkillImportReportView }) {
  return (
    <div data-import-report={report.dryRun ? "preview" : "done"} className="space-y-3">
      {report.imported.length > 0 ? (
        <ul className="space-y-2">
          {report.imported.map((skill) => (
            <li key={skill.name} className={`${listItemClass()} text-sm`}>
              <span className="mr-2 font-medium">{skill.name}</span>
              <Badge tone="success">{report.dryRun ? "Ready to import" : "Imported"}</Badge>
              <p className="mt-1 text-xs text-vp-muted">
                Asks for: {skill.declaredCapabilities.join(", ") || "no permissions"}
              </p>
            </li>
          ))}
        </ul>
      ) : null}
      {report.skipped.map((skill) => (
        <p key={skill.name} className="text-sm text-vp-muted">
          Skipped {skill.name}: {skill.reason}
        </p>
      ))}
      {report.rejected.map((skill, index) => (
        <Problem
          key={`${skill.sourcePath}-${index}`}
          problem={explainImportProblem(skill.reason, skill.code)}
        >
          <p className="mt-1 text-xs text-vp-muted">
            {skill.name ? `${skill.name}: ` : ""}
            {skill.reason}
          </p>
        </Problem>
      ))}
    </div>
  );
}

function ImportTab({ actions }: { actions: SignedIndexActions }) {
  const [text, setText] = useState("");
  const [folder, setFolder] = useState("");
  const [overwrite, setOverwrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ImportProblem | null>(null);
  const [verified, setVerified] = useState<{ envelope: unknown; index: VerifiedIndexView } | null>(
    null
  );
  const [report, setReport] = useState<SkillImportReportView | null>(null);

  /** Results describe one exact input, so changing it clears them. */
  function changed(): void {
    setProblem(null);
    setReport(null);
  }

  async function step(run: () => Promise<void>): Promise<void> {
    setBusy(true);
    changed();
    try {
      await run();
    } catch (err: unknown) {
      setProblem(explainImportProblem(messageOf(err)));
    } finally {
      setBusy(false);
    }
  }

  const verify = (): Promise<void> =>
    step(async () => {
      setVerified(null);
      let envelope: unknown;
      try {
        envelope = JSON.parse(text);
      } catch {
        setProblem({
          title: "This is not valid JSON",
          help: "Paste the whole index file.",
          code: "",
        });
        return;
      }
      const index = await actions.request<VerifiedIndexView>("index.verify", {
        envelope,
        requireSigned: true,
      });
      if (index.ok) setVerified({ envelope, index });
      else setProblem(explainImportProblem(index.reason ?? "", index.code));
      actions.onChanged();
    });

  const importSkills = (dryRun: boolean): Promise<void> =>
    step(async () => {
      if (!verified) return;
      const next = await actions.request<SkillImportReportView>("skills.import", {
        sourceDir: folder.trim(),
        envelope: verified.envelope,
        overwrite,
        dryRun,
      });
      setReport(next);
      if (dryRun || next.imported.length === 0) return;
      actions.notify(
        "success",
        `Imported ${next.imported.length} skill${next.imported.length === 1 ? "" : "s"}.`
      );
      actions.onChanged();
    });

  const ready = report?.dryRun ? report.imported : [];
  const entries = verified?.index.payload?.entries ?? [];

  return (
    <div className="space-y-5">
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          void verify();
        }}
      >
        <h3 className="text-sm font-semibold">1. Verify the signed index</h3>
        <TextArea
          label="Signed index (JSON)"
          mono
          rows={6}
          value={text}
          hint="Checking an index changes nothing on this machine."
          onChange={(value) => {
            setText(value);
            setVerified(null);
            changed();
          }}
        />
        <Button
          type="submit"
          variant={verified ? "secondary" : "primary"}
          disabled={busy || !text.trim()}
        >
          Verify index
        </Button>
      </form>

      {verified ? (
        <div data-index-verified className={listItemClass()}>
          <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
            <Badge tone="success">Signature verified</Badge>
            {verified.index.payload?.indexId}
          </p>
          <p className="mt-1 text-xs text-vp-muted">
            Signed with {verified.index.keyId}. Contains{" "}
            {entries.map((entry) => `${entry.id} ${entry.version}`).join(", ") || "nothing"}.
          </p>
        </div>
      ) : null}

      {verified ? (
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void importSkills(true);
          }}
        >
          <h3 className="text-sm font-semibold">2. Preview and import the skills</h3>
          <TextField
            label="Library folder"
            mono
            value={folder}
            placeholder="/path/to/skill-library"
            hint="A folder on the machine that runs the gateway."
            onChange={(value) => {
              setFolder(value);
              changed();
            }}
          />
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={overwrite}
              onChange={(event) => {
                setOverwrite(event.target.checked);
                changed();
              }}
              className="accent-vp-electric"
            />
            Replace existing skills
          </label>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || !folder.trim()}>
              Preview import
            </Button>
            <Button
              variant="primary"
              disabled={busy || ready.length === 0}
              onClick={() =>
                actions.confirm({
                  title: `Import ${ready.length} skill${ready.length === 1 ? "" : "s"}?`,
                  body: `${ready.map((skill) => skill.name).join(", ")} will be available to your agents.${
                    overwrite ? " Installed skills with the same name are replaced." : ""
                  }`,
                  confirmLabel: "Import",
                  tone: overwrite ? "danger" : "primary",
                  onConfirm: () => void importSkills(false),
                })
              }
            >
              Import
            </Button>
          </div>
        </form>
      ) : null}

      {problem ? <Problem problem={problem} /> : null}
      {report ? <ImportReport report={report} /> : null}
    </div>
  );
}

export function SignedIndexPanel({
  keys,
  lastVerification,
  importedSkills,
  actions,
  onRefresh,
}: {
  keys: TrustedIndexKeyView[];
  lastVerification: IndexVerificationView | null;
  importedSkills: ImportedSkillView[];
  actions: SignedIndexActions;
  onRefresh: () => void;
}) {
  const [tab, setTab] = useState<IndexTab>("keys");

  return (
    <Card
      id="indexes"
      title="Signed index"
      description="Import skills only from publishers you trust. Anything unsigned or changed is refused."
      actions={
        <Button size="sm" onClick={onRefresh}>
          <IconRefresh className="h-3.5 w-3.5" /> Refresh
        </Button>
      }
    >
      <p
        data-index-verification="status"
        className="mb-4 flex flex-wrap items-center gap-2 text-sm text-vp-muted"
      >
        Last check:
        {lastVerification ? (
          <>
            <StatusBadge
              status={lastVerification.ok ? "Verified" : "Failed"}
              tone={lastVerification.ok ? "verified" : "block"}
            />
            <Timestamp value={lastVerification.verifiedAt} />
            {lastVerification.ok
              ? null
              : explainImportProblem(lastVerification.reason ?? "", lastVerification.code).title}
          </>
        ) : (
          <StatusBadge status="Nothing verified yet" tone="muted" />
        )}
      </p>
      <Tabs label="Signed index views" value={tab} tabs={TABS} onChange={setTab}>
        {tab === "keys" ? <KeysTab keys={keys} actions={actions} /> : null}
        {tab === "import" ? <ImportTab actions={actions} /> : null}
        {tab === "skills" ? (
          importedSkills.length === 0 ? (
            <EmptyState title="No imported skills">
              Skills you import from a signed index appear here with their fingerprint.
            </EmptyState>
          ) : (
            <ul className="space-y-3">
              {importedSkills.map((skill) => (
                <li
                  key={`${skill.layer}:${skill.name}`}
                  data-imported-skill={skill.name}
                  className={listItemClass()}
                >
                  <p className="text-sm font-medium">{skill.name}</p>
                  <p className="mt-1 flex flex-wrap gap-x-3 text-xs text-vp-muted">
                    <span>{skill.layer} layer</span>
                    <span>
                      sha256{" "}
                      <span data-skill-digest={skill.name} className="font-mono">
                        {skill.provenance ? shortDigest(skill.provenance.sha256) : "not recorded"}
                      </span>
                    </span>
                    {skill.provenance ? <Timestamp value={skill.provenance.importedAt} /> : null}
                  </p>
                </li>
              ))}
            </ul>
          )
        ) : null}
      </Tabs>
    </Card>
  );
}
