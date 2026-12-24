import { useState } from "react";
import { download } from "../../sessionExport.js";

export function ArtifactCard({
  content,
  runId,
  artifactId,
  attach,
}: {
  content: string;
  runId: string;
  artifactId: string;
  attach: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="my-2 rounded-lg bg-vp-fill p-2 text-sm"
    >
      <summary className="cursor-pointer">Output artifact · {content.length} characters</summary>
      {open ? (
        <>
          <p>Source run {runId}</p>
          <pre tabIndex={0} className="max-h-52 overflow-auto whitespace-pre-wrap">
            {content.slice(0, 4096)}
            {content.length > 4096 ? "…" : ""}
          </pre>
          <button type="button" className="mr-3" onClick={() => download(content, "output.txt")}>
            Download output
          </button>
          <button type="button" onClick={() => attach(artifactId)}>
            Attach output
          </button>
        </>
      ) : null}
    </details>
  );
}
