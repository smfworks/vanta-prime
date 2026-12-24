import { contextUsage } from "@vanta-prime/runtime";
export function botContext(turns: { content: string }[], limit?: number) {
  return { ...contextUsage(turns), historyCharacterLimit: limit };
}
