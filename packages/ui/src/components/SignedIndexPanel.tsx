import { useState } from "react";
import {
  keyStatusLabel,
  shortDigest,
  verificationLabel,
  type ImportedSkillView,
  type IndexVerificationView,
  type Phase7Tone,
  type TrustedIndexKeyView,
} from "../phase7Ui.js";
import { IconKey, IconRefresh } from "./icons.js";
import { SectionTitle } from "./primitives.js";

const BADGE_TONES: Record<Phase7Tone, string> = {
  muted: "border-vp-border/80 bg-vp-void/50 text-vp-muted",
  verified: "border-vp-verified/40 bg-vp-verified/10 text-vp-verified",
  block: "border-vp-block/40 bg-vp-block/10 text-vp-block",
  warn: "border-vp-warn/40 bg-vp-warn/10 text-vp-warn",
};

type IndexTab = "keys" | "skills";

function StatusBadge({ status, tone }: { status: string; tone: Phase7Tone }) {
  return (
    <span
      className={`rounded-full border px-2 py-0.5 font-mono text-[9px] uppercase tracking-[0.14em] ${BADGE_TONES[tone]}`}
    >
      {status.replaceAll("_", " ")}
    </span>
  );
}

export function SignedIndexPanel({
  keys,
  lastVerification,
  importedSkills,
  onRefresh,
}: {
  keys: TrustedIndexKeyView[];
  lastVerification: IndexVerificationView | null;
  importedSkills: ImportedSkillView[];
  onRefresh: () => void;
}) {
  const [tab, setTab] = useState<IndexTab>("keys");
  const activeKeys = keys.filter((key) => !key.revoked).length;

  return (
    <section id="indexes" className="vp-panel overflow-hidden rounded-2xl">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vp-border/70 px-5 py-4">
        <SectionTitle
          icon={<IconKey />}
          kicker="Trust store and provenance"
          title="Signed Index & Skill Importers"
          meta={`${activeKeys} active keys · ${importedSkills.length} imported skills`}
        />
        <button
          type="button"
          onClick={onRefresh}
          className="vp-button-ghost inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-[10px] font-medium"
        >
          <IconRefresh className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      <div className="space-y-4 p-5">
        <p
          data-index-verification="status"
          className="rounded-xl border border-vp-electric/30 bg-vp-electric/10 px-3 py-2 text-xs leading-5 text-vp-text"
        >
          Signed-index verification: {verificationLabel(lastVerification)}. Untrusted,
          revoked, or mismatched indexes fail closed.
        </p>

        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Signed index views">
          {(
            [
              ["keys", "Trusted keys"],
              ["skills", "Imported skills"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`cursor-pointer rounded-lg px-3 py-1.5 text-[10px] font-medium ${
                tab === id
                  ? "border border-vp-electric/40 bg-vp-electric/10 text-vp-electric"
                  : "vp-button-ghost"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === "keys" ? (
          <div className="space-y-2">
            {keys.length === 0 ? (
              <p className="text-xs text-vp-muted">No trusted index keys.</p>
            ) : (
              keys.map((key) => (
                <div
                  key={key.keyId}
                  data-index-key={key.keyId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-vp-border/70 bg-vp-void/40 px-4 py-3"
                >
                  <div>
                    <div className="font-mono text-xs text-vp-text">{key.keyId}</div>
                    <div className="mt-1 font-mono text-[10px] text-vp-muted">
                      added {key.addedAt}
                    </div>
                  </div>
                  <StatusBadge
                    status={keyStatusLabel(key.revoked)}
                    tone={key.revoked ? "block" : "verified"}
                  />
                </div>
              ))
            )}
          </div>
        ) : null}

        {tab === "skills" ? (
          <div className="space-y-2">
            {importedSkills.length === 0 ? (
              <p className="text-xs text-vp-muted">No imported skills with provenance sidecars.</p>
            ) : (
              importedSkills.map((skill) => (
                <article
                  key={`${skill.layer}:${skill.name}`}
                  data-imported-skill={skill.name}
                  className="rounded-xl border border-vp-border/70 bg-vp-void/40 px-4 py-3"
                >
                  <div className="text-sm font-semibold text-vp-text">{skill.name}</div>
                  <div className="mt-1 font-mono text-[10px] text-vp-muted">{skill.layer}</div>
                  <div
                    data-skill-digest={skill.name}
                    className="mt-2 font-mono text-[10px] text-vp-electric"
                  >
                    {skill.provenance ? shortDigest(skill.provenance.sha256) : "no digest"}
                  </div>
                </article>
              ))
            )}
          </div>
        ) : null}
      </div>
    </section>
  );
}
