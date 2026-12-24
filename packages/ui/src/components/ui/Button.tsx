import type { ButtonHTMLAttributes } from "react";

export type ButtonVariant = "primary" | "secondary" | "danger";

const VARIANTS: Record<ButtonVariant, string> = {
  primary: "vp-button-primary font-semibold",
  secondary: "vp-button-ghost font-medium",
  danger:
    "border border-vp-block/50 bg-vp-block/10 font-semibold text-vp-block not-disabled:hover:bg-vp-block/15 disabled:border-dashed disabled:border-vp-border disabled:bg-transparent disabled:text-vp-muted",
};

export function Button({
  variant = "secondary",
  size = "md",
  className = "",
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: "sm" | "md";
}) {
  const sizing = size === "sm" ? "px-2.5 py-1.5 text-xs" : "px-3.5 py-2 text-sm";
  return (
    <button
      type={type}
      className={`inline-flex cursor-pointer items-center justify-center gap-1.5 vp-action rounded-[var(--vp-control-radius)] disabled:cursor-not-allowed ${sizing} ${VARIANTS[variant]} ${className}`}
      {...rest}
    />
  );
}
