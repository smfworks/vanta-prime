import {
  evaluatePluginVerifyChecks,
  type PluginVerifyCheck,
  type PluginVerifyResult,
} from "@vanta-prime/plugins";

export interface VerifierFixtureCase {
  name: string;
  args: Record<string, unknown>;
  checks: PluginVerifyCheck[];
  expectPassed: boolean;
}

export interface VerifierFixtures {
  passing: VerifierFixtureCase;
  failing: VerifierFixtureCase;
  unverified: VerifierFixtureCase;
  evaluate: (
    checks: readonly PluginVerifyCheck[],
    args: Record<string, unknown>
  ) => PluginVerifyResult;
}

const SAMPLE_CHECKS: PluginVerifyCheck[] = [
  { name: "text-required", field: "text", assert: "required" },
  { name: "text-string", field: "text", assert: "string" },
  { name: "text-max", field: "text", assert: "maxLength", value: 64 },
];

/**
 * Prebuilt property-check fixtures so plugin authors can unit-test passing,
 * failing, and unverified tool arguments without assembling a full host.
 */
export const verifierFixtures: VerifierFixtures = {
  passing: {
    name: "passing-echo-args",
    args: { text: "hello" },
    checks: SAMPLE_CHECKS,
    expectPassed: true,
  },
  failing: {
    name: "failing-echo-args",
    args: { text: "" },
    checks: SAMPLE_CHECKS,
    expectPassed: false,
  },
  unverified: {
    name: "unverified-missing-checks",
    args: { text: "hello" },
    checks: [],
    expectPassed: true,
  },
  evaluate: evaluatePluginVerifyChecks,
};
