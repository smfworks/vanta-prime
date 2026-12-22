import type { ConnectionPhase } from "../connectionState.js";
import { isLocalGateway } from "../gateway.js";
import { ConnectionBadge } from "./ConsoleHeader.js";
import { Badge, Button, Card } from "./primitives.js";
import { ThemeSelector } from "./ThemeSelector.js";

export function ConnectionPanel({
  gateway,
  phase,
  version,
  setupSkipped,
  onChangeGateway,
  onOpenWizard,
}: {
  gateway: string;
  phase: ConnectionPhase;
  version: string;
  setupSkipped: boolean;
  onChangeGateway: () => void;
  onOpenWizard: () => void;
}) {
  return (
    <>
      <Card
        id="connection"
        title="Connection"
        description="The gateway this console is using."
        actions={<ConnectionBadge phase={phase} />}
      >
        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[10rem_1fr]">
          <dt className="text-vp-muted">Gateway address</dt>
          <dd className="flex flex-wrap items-center gap-2">
            <span className="break-all font-mono text-xs">{gateway}</span>
            <Badge>{isLocalGateway(gateway) ? "Local" : "Remote"}</Badge>
          </dd>
          <dt className="text-vp-muted">Gateway version</dt>
          <dd>{version || "Unavailable"}</dd>
          <dt className="text-vp-muted">Token storage</dt>
          <dd>This browser tab only. Signing out removes it.</dd>
        </dl>
        <div className="mt-5 flex flex-wrap gap-2">
          <Button onClick={onChangeGateway}>Sign out and change gateway</Button>
          <Button onClick={onOpenWizard}>
            {setupSkipped ? "Resume setup" : "Open setup wizard"}
          </Button>
        </div>
      </Card>
      <Card
        id="appearance"
        title="Appearance"
        description="Saved in this browser. System follows your device."
      >
        <ThemeSelector />
      </Card>
    </>
  );
}
