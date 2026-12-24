export function searchTurns(turns: { content: string }[], query: string) {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  return turns
    .flatMap(({ content }, index) => {
      const offset = content.toLowerCase().indexOf(needle);
      return offset < 0
        ? []
        : [{ index, preview: content.slice(Math.max(0, offset - 32), offset + 96) }];
    })
    .slice(0, 50);
}
