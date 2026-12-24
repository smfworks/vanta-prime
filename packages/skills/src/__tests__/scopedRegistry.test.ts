import { expect, it } from "vitest";
import { ScopedRegistry, type SkillRegistry, skillPermitted } from "../index.js";
it("revokes visibility, loading and resource access on the next invocation", async () => {
  let granted = true;
  const skill = {
    name: "outline",
    vanta: { requestedCapabilities: ["filesystem.readWorkspace"], agentScope: "alpha" },
  };
  const catalog = new ScopedRegistry(
    {
      listSummaries: () => [skill],
      loadSkill: async () => skill,
    } as unknown as SkillRegistry,
    (s) => skillPermitted(s, "alpha", () => granted)
  );
  expect(await catalog.loadSkill("outline")).toEqual(skill);
  granted = false;
  expect(catalog.listSummaries()).toEqual([]);
  await expect(catalog.loadSkill("outline")).rejects.toThrow();
  await expect(catalog.readSkillResource("outline", "example")).rejects.toThrow();
});
