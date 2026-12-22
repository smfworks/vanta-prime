/** A labelled on/off control. The state is written out, never shown by colour alone. */
export function Switch({
  label,
  shortLabel,
  checked,
  disabled = false,
  title,
  onChange,
}: {
  label: string;
  /** Shown instead of the label on narrow screens. */
  shortLabel?: string;
  /** Undefined while the value is unknown, so a guess is never shown. */
  checked: boolean | undefined;
  disabled?: boolean;
  title?: string;
  onChange: (checked: boolean) => void;
}) {
  const on = checked === true;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={title}
      disabled={disabled || checked === undefined}
      onClick={() => onChange(!on)}
      className={`inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs font-medium disabled:cursor-not-allowed ${
        on
          ? "border-vp-electric/40 bg-vp-electric/10 text-vp-electric"
          : "border-vp-border text-vp-muted hover:text-vp-text"
      }`}
    >
      {shortLabel ? (
        <>
          <span className="hidden sm:inline">{label}</span>
          <span className="sm:hidden">{shortLabel}</span>
        </>
      ) : (
        <span>{label}</span>
      )}
      <span
        aria-hidden="true"
        className="relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border border-current"
      >
        <span
          className={`absolute h-2.5 w-2.5 rounded-full bg-current transition-all ${on ? "left-3.5" : "left-0.5"}`}
        />
      </span>
      <span className="w-5 text-left">{checked === undefined ? "…" : on ? "on" : "off"}</span>
    </button>
  );
}
