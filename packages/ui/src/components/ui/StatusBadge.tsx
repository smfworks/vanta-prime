import { Badge, type Tone } from "./Badge.js";

/** The tone names used by the pure view helpers. */
export type StatusTone = "muted" | "verified" | "block" | "warn";

const TONES: Record<StatusTone, Tone> = {
  muted: "neutral",
  verified: "success",
  block: "danger",
  warn: "attention",
};

/** A gateway status, written out in words. */
export function StatusBadge({ status, tone }: { status: string; tone: StatusTone }) {
  return <Badge tone={TONES[tone]}>{status.replaceAll("_", " ")}</Badge>;
}
