import { AuditExplorer, type AuditSource } from "./activity/AuditExplorer.js";
import { IconLock } from "./icons.js";
import { SectionTitle } from "./primitives.js";

export function AuditPanel({ source }: { source: AuditSource }) {
  return (
    <section id="audit" className="vp-panel overflow-hidden rounded-2xl">
      <div className="border-b border-vp-border/70 px-5 py-4">
        <SectionTitle
          icon={<IconLock />}
          kicker="Every decision the gateway made, in a log that shows tampering"
          title="Audit"
        />
      </div>
      <div className="p-4 sm:p-5">
        <AuditExplorer source={source} />
      </div>
    </section>
  );
}
