/** The look of one entry in a list, whether or not it can be selected. */
export function listItemClass(selected = false, interactive = false): string {
  return `min-w-0 rounded-[10px] border p-3.5 text-left [overflow-wrap:anywhere] ${
    selected
      ? "border-vp-electric/50 bg-vp-electric/10"
      : `border-vp-border ${interactive ? "hover:bg-vp-fill" : ""}`
  } ${interactive ? "block w-full cursor-pointer" : ""}`;
}
