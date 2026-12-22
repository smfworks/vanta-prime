import { Button } from "./Button.js";
import { Dialog } from "./Dialog.js";

export interface ConfirmRequest {
  title: string;
  /** Say exactly what will change and whether it can be undone. */
  body: string;
  confirmLabel: string;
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
      <div className="mt-6 flex justify-end gap-2">
        {/* Cancel comes first so it receives focus when the dialog opens. */}
        <Button onClick={onClose}>Cancel</Button>
        <Button
          variant="danger"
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
