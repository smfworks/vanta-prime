export function contextUsage(turns: { content: string }[]) {
  return {
    estimated: true,
    tokens: Math.ceil(turns.reduce((n, t) => n + t.content.length, 0) / 4),
  };
}
