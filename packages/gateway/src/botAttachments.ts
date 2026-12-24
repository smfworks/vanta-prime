import { createHash } from "node:crypto";
export function attachment(content: string, name: unknown = "document.txt") {
  if (
    typeof name !== "string" ||
    name.length > 160 ||
    !content ||
    Buffer.byteLength(content) > 180000
  )
    throw Error("Invalid attachment size or name");
  const image = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(content);
  if (image) {
    const bytes = Buffer.from(image[2]!, "base64");
    const signature = bytes.toString("hex", 0, 12);
    if (
      bytes.length < 24 ||
      bytes.toString("base64") !== image[2] ||
      !(image[1] === "png"
        ? signature.startsWith("89504e470d0a1a0a")
        : image[1] === "jpeg"
          ? signature.startsWith("ffd8ff")
          : /^52494646........57454250$/.test(signature))
    )
      throw Error("Invalid image");
    return {
      type: "image" as const,
      mimeType: "image/" + image[1],
      byteSize: bytes.length,
      imageSha256: createHash("sha256").update(bytes).digest("hex"),
      dataUri: content,
    };
  }
  if (
    !/\.(txt|md|csv|tsv|json|tsx?|jsx?|py|css|sql|ya?ml|sh|diff)$/i.test(name) ||
    /^data:/i.test(content) ||
    /[\x00-\x08\x0e-\x1f\ufffd]/.test(content)
  )
    throw Error("Unsupported document");
  return { type: "text" as const, text: content };
}
