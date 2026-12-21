import type {
  PropertyCheckRegistry,
  RegisteredPropertyCheck,
} from "./types.js";

export class MapPropertyCheckRegistry implements PropertyCheckRegistry {
  private readonly checks = new Map<string, RegisteredPropertyCheck>();

  register(name: string, check: RegisteredPropertyCheck): void {
    this.checks.set(name, check);
  }

  list(): Array<{ name: string; check: RegisteredPropertyCheck }> {
    return [...this.checks.entries()].map(([name, check]) => ({ name, check }));
  }
}
