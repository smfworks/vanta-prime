import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import { join, resolve } from "node:path";

// Directory distributions use fixed names only. Never resolve a path from a manifest.
function boundedFile(path: string, max: number) {
  if (realpathSync(path) !== resolve(path)) throw Error("Indirect bundle path.");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > max) throw Error("Invalid bundle file.");
    const bytes = Buffer.alloc(stat.size);
    if (readSync(fd, bytes) !== bytes.length) throw Error("Incomplete bundle.");
    return bytes;
  } finally {
    closeSync(fd);
  }
}
export function readBotBundle(input: string) {
  const root = resolve(input);
  if (!lstatSync(root).isDirectory()) return boundedFile(root, 180000).toString("utf8");
  if (root !== realpathSync(root)) throw Error("Indirect bundle directory.");
  const files = readdirSync(root);
  if (files.some((name) => !["bot.json", "SOUL.md", "assets"].includes(name)))
    throw Error("Unsupported bundle entry.");
  const data = JSON.parse(boundedFile(join(root, "bot.json"), 180000).toString("utf8"));
  if (files.includes("SOUL.md")) {
    if (data.persona?.file !== "SOUL.md" || "systemPrompt" in data.persona)
      throw Error("Invalid persona reference.");
    delete data.persona.file;
    data.persona.systemPrompt = boundedFile(join(root, "SOUL.md"), 32000).toString("utf8");
  }
  if (files.includes("assets")) {
    const assets = join(root, "assets");
    if (
      !lstatSync(assets).isDirectory() ||
      readdirSync(assets).join() !== "avatar.rgba" ||
      data.avatarPixels !== undefined
    )
      throw Error("Invalid bundle assets.");
    data.avatarPixels = boundedFile(join(assets, "avatar.rgba"), 16384).toString("base64");
  }
  return JSON.stringify(data);
}
