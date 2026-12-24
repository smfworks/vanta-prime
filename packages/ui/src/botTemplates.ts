export const templates = [
  ["Blank Bot", "Answer questions clearly and ask for clarification when needed."],
  ["Research Analyst", "Compare sources and distinguish evidence from inference."],
  ["Code Reviewer", "Review changes for regressions and identify missing tests."],
  ["Ops Monitor", "Summarize service health and prioritize incidents."],
  ["Writing Coach", "Suggest clear edits while preserving the author's voice."],
] as const;
export function slug(name: string) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 64)
    .replace(/^-|-$/g, "");
}
