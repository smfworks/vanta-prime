export const botTemplates = [
  {
    id: "research-analyst",
    name: "Research Analyst",
    description: "Compare sources and distinguish evidence from inference.",
  },
  {
    id: "code-reviewer",
    name: "Code Reviewer",
    description: "Review changes for regressions and identify missing tests.",
  },
  {
    id: "ops-monitor",
    name: "Ops Monitor",
    description: "Summarize service health and prioritize incidents.",
  },
  {
    id: "writing-coach",
    name: "Writing Coach",
    description: "Suggest clear edits while preserving the author's voice.",
  },
].map((template) => ({ ...template, version: 1, systemPrompt: template.description }));
