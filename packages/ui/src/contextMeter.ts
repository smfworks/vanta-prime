export type Usage = { estimated?: boolean; promptTokens: number };
export function contextLabel(tokens: number, draft: string, usage?: Usage) {
  return [
    tokens + " estimated transcript tokens",
    Math.ceil(draft.length / 4) + " estimated draft tokens",
    usage
      ? usage.promptTokens + (usage.estimated ? " estimated" : " measured") + " last prompt tokens"
      : "Provider usage unavailable",
  ].join(" · ");
}
