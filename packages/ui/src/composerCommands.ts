export function slashQuery(text: string, caret: number) {
  const prefix = text.slice(0, caret);
  if (prefix.split(/^(?:\s*)(?:```|~~~)/m).length % 2 === 0) return;
  return /(?:^|\s)\/([\w.-]*)$/.exec(prefix)?.[1]?.toLowerCase();
}
export function insertCommand(text: string, caret: number, query: string, value: string) {
  return text.slice(0, caret - query.length - 1) + value + text.slice(caret);
}
