import type { SessionOwnership } from "@vanta-prime/memory";
import { attachment } from "./botAttachments.js";
import { mismatch } from "./botScope.js";
export function chatParts(
  owner: SessionOwnership,
  session: string,
  prompt: string,
  items: unknown
) {
  if (!Array.isArray(items) || items.length > 8) throw Error("Invalid attachments");
  const images: ReturnType<typeof attachment>[] = [];
  const lines = [prompt];
  for (const item of items) {
    if (typeof item?.assetId !== "string") return mismatch();
    let asset;
    try {
      asset = owner.asset(item.assetId);
    } catch {
      return mismatch();
    }
    if (asset.sessionId !== session) return mismatch();
    const part = attachment(asset.content);
    if (part.type === "image") images.push(part);
    else lines.push(JSON.stringify({ attachment: part.text }));
  }
  const userPrompt = lines.join("\n");
  return {
    userPrompt,
    userParts: images.length ? [{ type: "text" as const, text: userPrompt }, ...images] : undefined,
  };
}

export async function interruptible<T>(signal: AbortSignal, work: Promise<T>) {
  let abort!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
  try {
    return await Promise.race([work, stopped]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
