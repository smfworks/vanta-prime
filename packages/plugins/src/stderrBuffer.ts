import { scrubSecrets } from "@vanta-prime/policy";

export class BoundedStderrBuffer {
  private chunks: string[] = [];
  private size = 0;
  private readonly maxBytes: number;
  private readonly extraSecrets: string[];

  constructor(maxBytes: number, extraSecrets: readonly string[] = []) {
    this.maxBytes = maxBytes;
    this.extraSecrets = extraSecrets.filter((secret) => secret.length >= 8);
  }

  append(chunk: string): void {
    const scrubbed = this.scrub(chunk);
    this.chunks.push(scrubbed);
    this.size += Buffer.byteLength(scrubbed, "utf8");
    while (this.size > this.maxBytes && this.chunks.length > 0) {
      const removed = this.chunks.shift();
      if (removed) this.size -= Buffer.byteLength(removed, "utf8");
    }
  }

  snapshot(): string {
    return this.scrub(this.chunks.join(""));
  }

  private scrub(text: string): string {
    let out = scrubSecrets(text);
    for (const secret of this.extraSecrets) {
      if (secret && out.includes(secret)) {
        out = out.split(secret).join("[REDACTED]");
      }
    }
    return out;
  }
}

export function scrubHostError(
  text: string,
  extraSecrets: readonly string[] = []
): string {
  let out = scrubSecrets(text);
  for (const secret of extraSecrets) {
    if (secret.length >= 8 && out.includes(secret)) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  return out.slice(0, 500);
}
