// Persist text and managed references for seven days. Never store file bytes here.
export function draftKey(base: string, key: string) {
  return JSON.stringify(["chat.draft", base, key]);
}
export function storedDraft(base: string, key: string, value?: string) {
  try {
    const id = draftKey(base, key);
    if (!draftEnabled(base, key)) {
      localStorage.removeItem(id);
      return "";
    }
    if (value !== undefined) {
      if (value)
        localStorage.setItem(id, JSON.stringify({ text: value, until: Date.now() + 604800000 }));
      else localStorage.removeItem(id);
      return value;
    }
    const item = JSON.parse(localStorage.getItem(id) ?? "null");
    if (item?.until > Date.now() && typeof item.text === "string") return item.text as string;
    localStorage.removeItem(id);
  } catch {}
  return "";
}

export function draftEnabled(base: string, key: string, value?: boolean) {
  try {
    const id = draftKey(base, key) + ".disabled";
    if (value === true) localStorage.removeItem(id);
    if (value === false) localStorage.setItem(id, "1");
    return !localStorage.getItem(id);
  } catch {
    return false;
  }
}

// Only managed references go into the durable attachment tray.
export interface ManagedFile {
  name: string;
  assetId: string;
}
export function managedDraft(base: string, key: string, files?: ManagedFile[]) {
  try {
    const id = draftKey(base, key) + ".files";
    if (!draftEnabled(base, key) || files?.length === 0) {
      localStorage.removeItem(id);
      return [];
    }
    if (files) {
      localStorage.setItem(id, JSON.stringify({ files, until: Date.now() + 604800000 }));
      return files;
    }
    const record = JSON.parse(localStorage.getItem(id) ?? "null");
    if (record?.until > Date.now() && Array.isArray(record.files))
      return (record.files as ManagedFile[])
        .filter((f) => typeof f?.name === "string" && typeof f.assetId === "string")
        .slice(0, 8);
    localStorage.removeItem(id);
  } catch {}
  return [];
}
