import { useState } from "react";
import { RecoveryGuide, type RecoveryProps } from "./activity/RecoveryGuide.js";
import { IconAlert } from "./icons.js";
import { Button } from "./primitives.js";

/** Shown in every area while the gateway is locked down. */
export function IntegrityBanner(props: RecoveryProps) {
  const [open, setOpen] = useState(false);
  const { lockdown } = props;
  if (!lockdown.active) return null;
  const reason = lockdown.reason.replace(/\.$/, "") || "An integrity check failed";
  return (
    // Opaque backing, because the bar is sticky and content scrolls under it.
    <div className="bg-vp-void">
      <div role="alert" className="border-b-2 border-vp-block bg-vp-block/10 px-4 py-3 sm:px-6">
        <div className="mx-auto flex max-w-[1352px] flex-wrap items-center justify-between gap-3 text-sm">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <span className="mt-1 text-vp-block">
              <IconAlert />
            </span>
            <div className="min-w-0">
              <p className="font-semibold text-vp-block">Integrity lockdown</p>
              <p className="break-words">
                {reason}. The agent is paused and changes are blocked.
              </p>
            </div>
          </div>
          <Button size="sm" onClick={() => setOpen(true)}>
            Recovery steps
          </Button>
        </div>
      </div>
      {open ? <RecoveryGuide {...props} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}
