import type { ReactNode } from "react";
import { Button, type ButtonVariant } from "./Button.js";
import { Dialog } from "./Dialog.js";

export interface ConfirmRequest {
  title: string;
  /** Say exactly what will change and whether it can be undone. */
  body: string;
  /** Extra explanation, such as a list of changes. */
  details?: ReactNode;
  confirmLabel: string;
  /** Use "primary" when confirming does not destroy or expose anything. */
  tone?: Extract<ButtonVariant, "danger" | "primary">;
  onConfirm: () => void;
}

export function ConfirmDialog({
  request,
  onClose,
}: {
  request: ConfirmRequest | null;
  onClose: () => void;
}) {
  if (!request) return null;
  return (
    <Dialog title={request.title} onClose={onClose}>
      <p className="mt-2 break-words text-sm leading-6 text-vp-muted">{request.body}</p>
      {request.details ? <div className="mt-4 text-sm">{request.details}</div> : null}
      <div className="mt-6 flex flex-wrap justify-end gap-2">
        {/* Cancel comes first so it receives focus when the dialog opens. */}
        <Button autoFocus onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant={request.tone ?? "danger"}
          onClick={() => {
            onClose();
            request.onConfirm();
          }}
        >
          {request.confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}
