import {
  effectiveMode,
  intersectApprovalModes,
  ALWAYS_APPROVAL_CAPABILITIES,
  type EffectiveMode,
  type CapabilityKey,
  type VantaSecuritySettings,
} from "./settings.js";
export function effectiveBotPolicy(
  settings: VantaSecuritySettings,
  key: CapabilityKey,
  grant?: { enabled: boolean; approval?: "ask" | "allow" },
  origin: EffectiveMode = "allow"
): EffectiveMode {
  return intersectApprovalModes(
    effectiveMode(settings, key),
    grant?.enabled ? (grant.approval ?? "ask") : "deny",
    origin,
    ALWAYS_APPROVAL_CAPABILITIES.includes(key) ? "ask" : "allow"
  );
}
