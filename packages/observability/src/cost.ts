import {
  DEFAULT_CACHED_USD_PER_MILLION,
  DEFAULT_INPUT_USD_PER_MILLION,
  DEFAULT_OUTPUT_USD_PER_MILLION,
} from "./schema.js";

export interface CostRateCard {
  inputUsdPerMillion: number;
  outputUsdPerMillion: number;
  cachedUsdPerMillion: number;
}

export const DEFAULT_COST_RATES: CostRateCard = {
  inputUsdPerMillion: DEFAULT_INPUT_USD_PER_MILLION,
  outputUsdPerMillion: DEFAULT_OUTPUT_USD_PER_MILLION,
  cachedUsdPerMillion: DEFAULT_CACHED_USD_PER_MILLION,
};

function nonNegative(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return value;
}

export function estimateCostUsd(
  input: {
    inputTokens?: number;
    outputTokens?: number;
    cachedTokens?: number;
  },
  rates: CostRateCard = DEFAULT_COST_RATES
): number {
  const inputTokens = nonNegative(input.inputTokens ?? 0);
  const outputTokens = nonNegative(input.outputTokens ?? 0);
  const cachedTokens = nonNegative(input.cachedTokens ?? 0);
  const usd =
    (inputTokens * rates.inputUsdPerMillion +
      outputTokens * rates.outputUsdPerMillion +
      cachedTokens * rates.cachedUsdPerMillion) /
    1_000_000;
  return Math.round(usd * 1_000_000) / 1_000_000;
}
