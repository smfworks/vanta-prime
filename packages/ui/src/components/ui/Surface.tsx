import type { HTMLAttributes } from "react";
import type { SurfaceRole } from "../../theme.js";

export function Surface({ as: Tag = "div", layer = "surface", className = "", ...props }:
  HTMLAttributes<HTMLElement> & { as?: "section" | "div"; layer?: SurfaceRole }) {
  return <Tag {...props} className={`vp-panel min-w-0 rounded-[var(--vp-card-radius)] ${className}`}
    style={{ backgroundColor: `var(--vp-${layer})`, ...props.style }} />;
}
