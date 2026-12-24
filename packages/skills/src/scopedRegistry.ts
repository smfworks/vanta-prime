import type { SkillRegistry } from "./loader.js";
import type { SkillSummary } from "./schema.js";
export class ScopedRegistry {
  constructor(
    private shared: SkillRegistry,
    private allowed: (skill: SkillSummary) => boolean
  ) {}
  listSummaries() {
    return this.shared.listSummaries().filter(this.allowed);
  }
  private check(name: string) {
    if (!this.listSummaries().some((s) => s.name === name))
      throw new Error("Skill denied");
  }
  async loadSkill(name: string) {
    this.check(name);
    const skill = await this.shared.loadSkill(name);
    this.check(name);
    if (!this.allowed(skill)) throw new Error("Skill denied");
    return skill;
  }
  async readSkillResource(name: string, file: string) {
    this.check(name);
    const result = await this.shared.readSkillResource(name, file);
    this.check(name);
    return result;
  }
}
