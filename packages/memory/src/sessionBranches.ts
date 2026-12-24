export function branchPrefix<T extends { role: string }>(turns: T[], before: unknown) {
  if (before === undefined) return turns;
  if (typeof before !== "number" || !Number.isSafeInteger(before) || turns[before]?.role !== "user")
    throw Error("Invalid branch point");
  return turns.slice(0, before);
}
