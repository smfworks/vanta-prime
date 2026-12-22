import type { CapabilityStateLike } from "./capabilityGroups.js";

export interface FirstTask {
  id: string;
  title: string;
  description: string;
  prompt: string;
  /** Capability the task needs. Omitted when it works with everything off. */
  capability?: { key: string; label: string };
}

/** Offered when setup ends. Each prompt still works in an empty workspace. */
export const FIRST_TASKS: readonly FirstTask[] = [
  {
    id: "capabilities",
    title: "See what the agent can do",
    description: "Get a plain list of its tools and which ones need your approval.",
    prompt: "Which tools can you use right now, and which of them need my approval first?",
  },
  {
    id: "summarize",
    title: "Summarize a file",
    description: "The agent asks before it opens the file, so you also see an approval.",
    prompt:
      "Read README.md in my workspace and summarize it in five short bullet points. If there is no such file, ask me which file to read.",
    capability: { key: "filesystem.readWorkspace", label: "Read workspace files" },
  },
  {
    id: "plan",
    title: "Plan a small project",
    description: "Answer a few questions and get a first set of steps.",
    prompt:
      "Help me plan a small project. Ask me three short questions, then suggest the first steps.",
  },
];

/** Tasks that work now come first; the rest keep their order after them. */
export function firstTasksFor(
  capabilities: Record<string, CapabilityStateLike> | undefined
): Array<FirstTask & { ready: boolean }> {
  const tasks = FIRST_TASKS.map((task) => ({
    ...task,
    ready: !task.capability || capabilities?.[task.capability.key]?.enabled === true,
  }));
  return [...tasks.filter((task) => task.ready), ...tasks.filter((task) => !task.ready)];
}
