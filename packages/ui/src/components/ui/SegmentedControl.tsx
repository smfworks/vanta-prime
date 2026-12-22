import { useRef, type KeyboardEvent } from "react";

/**
 * One choice out of a few. Arrow keys only move focus: these controls grant
 * permissions, so choosing one always takes a separate Space, Enter or click.
 */
export function SegmentedControl<T extends string>({
  label,
  value,
  options,
  disabled = false,
  onChange,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  const group = useRef<HTMLDivElement | null>(null);

  function onKeyDown(event: KeyboardEvent): void {
    const forward = event.key === "ArrowRight" || event.key === "ArrowDown";
    const back = event.key === "ArrowLeft" || event.key === "ArrowUp";
    if (!forward && !back) return;
    event.preventDefault();
    const radios = [...(group.current?.querySelectorAll<HTMLElement>('[role="radio"]') ?? [])];
    const index = radios.indexOf(document.activeElement as HTMLElement);
    radios[(index + (forward ? 1 : -1) + radios.length) % radios.length]?.focus();
  }

  return (
    <div
      ref={group}
      role="radiogroup"
      aria-label={label}
      onKeyDown={onKeyDown}
      className="inline-flex rounded-md border border-vp-border bg-vp-void p-0.5"
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            disabled={disabled}
            onClick={() => {
              if (!selected) onChange(option.value);
            }}
            className={`cursor-pointer rounded px-3 py-1.5 text-xs font-medium disabled:cursor-not-allowed ${
              selected
                ? "bg-vp-elevated text-vp-text shadow-[inset_0_0_0_1px_var(--vp-accent)]"
                : "text-vp-muted hover:text-vp-text"
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
