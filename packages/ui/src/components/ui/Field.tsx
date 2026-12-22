import { useId, type InputHTMLAttributes, type TextareaHTMLAttributes } from "react";

interface FieldText {
  label: string;
  hint?: string;
  /** Replaces the hint and marks the field invalid. */
  error?: string;
  onChange: (value: string) => void;
}

const CONTROL = "vp-control w-full rounded-md px-3 py-2 text-sm";

function FieldNote({ id, hint, error }: { id: string; hint?: string; error?: string }) {
  if (!hint && !error) return null;
  return (
    <p id={id} className={`mt-1 text-xs ${error ? "text-vp-block" : "text-vp-muted"}`}>
      {error ?? hint}
    </p>
  );
}

/** A text input with a visible label. A placeholder alone disappears while typing. */
export function TextField({
  label,
  hint,
  error,
  mono = false,
  onChange,
  ...rest
}: FieldText & { mono?: boolean } & Omit<InputHTMLAttributes<HTMLInputElement>, "onChange">) {
  const id = useId();
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-vp-muted">
        {label}
      </label>
      <input
        id={id}
        aria-describedby={hint || error ? `${id}-note` : undefined}
        aria-invalid={error ? true : undefined}
        onChange={(event) => onChange(event.target.value)}
        className={`${CONTROL} h-10 ${mono ? "font-mono" : ""}`}
        {...rest}
      />
      <FieldNote id={`${id}-note`} hint={hint} error={error} />
    </div>
  );
}

export function TextArea({
  label,
  hint,
  error,
  mono = false,
  rows = 3,
  onChange,
  ...rest
}: FieldText & { mono?: boolean } & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "onChange">) {
  const id = useId();
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-vp-muted">
        {label}
      </label>
      <textarea
        id={id}
        rows={rows}
        aria-describedby={hint || error ? `${id}-note` : undefined}
        aria-invalid={error ? true : undefined}
        onChange={(event) => onChange(event.target.value)}
        className={`${CONTROL} vp-scroll ${mono ? "font-mono text-xs leading-5" : ""}`}
        {...rest}
      />
      <FieldNote id={`${id}-note`} hint={hint} error={error} />
    </div>
  );
}
