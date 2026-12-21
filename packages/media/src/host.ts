import type { MediaGenerateRequest, MediaGenerateResult } from "./generate.js";

export const MEDIA_GENERATE_HOST = Symbol.for("vanta.media.generate");

export type MediaGenerateHost = (
  request: MediaGenerateRequest
) => Promise<MediaGenerateResult>;

export function bindMediaGenerateHost(host: MediaGenerateHost | undefined): void {
  const target = globalThis as typeof globalThis & {
    [MEDIA_GENERATE_HOST]?: MediaGenerateHost;
  };
  if (host) {
    target[MEDIA_GENERATE_HOST] = host;
  } else {
    delete target[MEDIA_GENERATE_HOST];
  }
}

export function getMediaGenerateHost(): MediaGenerateHost | undefined {
  const target = globalThis as typeof globalThis & {
    [MEDIA_GENERATE_HOST]?: MediaGenerateHost;
  };
  return target[MEDIA_GENERATE_HOST];
}
