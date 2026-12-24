export interface Attachment {
  name: string;
  content: string;
  assetId?: string;
}
export async function readAttachments(files: FileList) {
  if (files.length > 8) throw Error("Choose up to eight files");
  return Promise.all(
    Array.from(files, async (file) => {
      if (!file.size || file.size > 120000) throw Error("Choose files up to 120 KB");
      const image = /^image\/(png|jpeg|webp)$/.test(file.type);
      if (!image && !/\.(txt|md|csv|tsv|json|tsx?|jsx?|py|css|sql|ya?ml|sh|diff)$/i.test(file.name))
        throw Error("Unsupported file type");
      const content = image
        ? await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = reject;
            reader.readAsDataURL(file);
          })
        : await file.text();
      if (!image && (/[\0\ufffd]/.test(content) || /^data:/i.test(content)))
        throw Error("Invalid document");
      return { name: file.name, content };
    })
  );
}
export function AttachmentTray({
  files,
  add,
  remove,
}: {
  files: Attachment[];
  add: (files: FileList) => void;
  remove: (file: Attachment) => void;
}) {
  return (
    <div className="min-w-0">
      <label htmlFor="chat-file">Attach files</label>{" "}
      <input
        id="chat-file"
        className="max-w-48"
        type="file"
        multiple
        onChange={(e) => {
          if (e.target.files) add(e.target.files);
          e.target.value = "";
        }}
      />
      {files.map((file, i) => (
        <div key={i} className="flex gap-2">
          <details>
            <summary>{file.name}</summary>
            {file.content.startsWith("data:image/") ? (
              <img className="max-h-20" src={file.content} alt={file.name} />
            ) : (
              <pre className="whitespace-pre-wrap">
                {file.content.slice(0, 500) || "Managed attachment"}
              </pre>
            )}
          </details>
          <button type="button" onClick={() => remove(file)}>
            Remove {file.name}
          </button>
        </div>
      ))}
    </div>
  );
}
