import type { PluginVerifyCheck } from "@vanta-prime/plugins";

/** Property checks for the first-party media_generate tool arguments. */
export const MEDIA_GENERATE_VERIFY_CHECKS: PluginVerifyCheck[] = [
  { name: "prompt-required", field: "prompt", assert: "required" },
  { name: "prompt-string", field: "prompt", assert: "string" },
  { name: "prompt-max", field: "prompt", assert: "maxLength", value: 4000 },
];
