import { useState } from "react";
import { copyText } from "../../clipboard.js";
export function TurnActions({
  text,
  reply,
  edit,
  retry,
}: {
  text: string;
  reply: (value: string) => void;
  edit?: () => void;
  retry?: () => void;
}) {
  const [status, set] = useState("Copy message");
  return (
    <div className="mt-2 flex flex-wrap gap-4 text-sm">
      <button
        onClick={async () => set((await copyText(text)) ? "Copied" : "Copy failed")}
        aria-live="polite"
      >
        {status}
      </button>
      <button onClick={() => reply(text)}>Reply with quote</button>
      {edit && <button onClick={edit}>Edit in branch</button>}
      {retry && <button onClick={retry}>Regenerate</button>}
    </div>
  );
}
