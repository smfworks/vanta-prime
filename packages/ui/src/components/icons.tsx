import type { ReactNode } from "react";

export type IconProps = { className?: string };

export function Glyph({
  className = "h-4 w-4",
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      focusable="false"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      {children}
    </svg>
  );
}

export function IconShield({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M12 3 4.5 6v5.4c0 4.5 3.1 7.9 7.5 9.6 4.4-1.7 7.5-5.1 7.5-9.6V6L12 3Z" />
      <path d="m9 12 2 2 4-4" />
    </Glyph>
  );
}

export function IconFolder({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
    </Glyph>
  );
}

export function IconTerminal({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="m4 17 6-6-6-6" />
      <path d="M12 19h8" />
    </Glyph>
  );
}

export function IconServer({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <rect x="4" y="4" width="16" height="6" rx="2" />
      <rect x="4" y="14" width="16" height="6" rx="2" />
      <path d="M8 7h.01M8 17h.01" />
    </Glyph>
  );
}

export function IconGlobe({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.5 2.5 3.8 5.5 3.8 9S14.5 18.5 12 21c-2.5-2.5-3.8-5.5-3.8-9S9.5 5.5 12 3Z" />
    </Glyph>
  );
}

export function IconNodes({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <circle cx="12" cy="5" r="2.2" />
      <circle cx="5" cy="19" r="2.2" />
      <circle cx="19" cy="19" r="2.2" />
      <path d="M12 7.2v3.1M6.7 17.1 10.8 13M17.3 17.1 13.2 13" />
    </Glyph>
  );
}

export function IconSparkles({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="m12 3 1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6L12 3Z" />
      <path d="m19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z" />
    </Glyph>
  );
}

export function IconCalendar({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M8 3v4M16 3v4M3 10h18" />
    </Glyph>
  );
}

export function IconSend({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="m22 2-7 20-4-9-9-4 20-7Z" />
      <path d="M22 2 11 13" />
    </Glyph>
  );
}

export function IconPlug({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M8 12h8M10 4v4M14 4v4M6 12v2a6 6 0 0 0 12 0v-2" />
    </Glyph>
  );
}

export function IconDatabase({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <ellipse cx="12" cy="5" rx="7" ry="3" />
      <path d="M5 5v7c0 1.7 3.1 3 7 3s7-1.3 7-3V5" />
      <path d="M5 12v7c0 1.7 3.1 3 7 3s7-1.3 7-3v-7" />
    </Glyph>
  );
}

export function IconLock({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <rect x="5" y="10" width="14" height="10" rx="2" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3" />
    </Glyph>
  );
}

export function IconAlert({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M12 3 2.8 19.2A1 1 0 0 0 3.7 21h16.6a1 1 0 0 0 .9-1.8L12 3Z" />
      <path d="M12 9v4M12 17h.01" />
    </Glyph>
  );
}

export function IconRefresh({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M20 11a8 8 0 1 0-2.3 5.7" />
      <path d="M20 4v7h-7" />
    </Glyph>
  );
}

export function IconCheck({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="m4 12 5 5L20 6" />
    </Glyph>
  );
}

export function IconX({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M6 6l12 12M18 6 6 18" />
    </Glyph>
  );
}

export function IconArrowRight({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M5 12h14M13 6l6 6-6 6" />
    </Glyph>
  );
}

export function IconPlus({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M12 5v14M5 12h14" />
    </Glyph>
  );
}

export function IconPower({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M12 3v9" />
      <path d="M7.5 6.8a7 7 0 1 0 9 0" />
    </Glyph>
  );
}

export function IconBolt({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="m13 2-8 12h7l-1 8 8-12h-7l1-8Z" />
    </Glyph>
  );
}

export function IconBranch({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <circle cx="6" cy="6" r="2.2" />
      <circle cx="6" cy="18" r="2.2" />
      <circle cx="18" cy="12" r="2.2" />
      <path d="M6 8.2v7.6M8.2 6h4.3A3.5 3.5 0 0 1 16 9.5V10" />
    </Glyph>
  );
}

export function IconTrash({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
    </Glyph>
  );
}

export function IconKey({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <circle cx="8" cy="15" r="4" />
      <path d="m11 12 9-9M17 5l2 2M14 8l2 2" />
    </Glyph>
  );
}

export function capabilityIcon(key: string): ReactNode {
  if (key.startsWith("filesystem")) return <IconFolder />;
  if (key.startsWith("shell")) return <IconTerminal />;
  if (key.startsWith("backends")) return <IconServer />;
  if (key.startsWith("network")) return <IconGlobe />;
  if (key.startsWith("browser")) return <IconGlobe />;
  if (key.startsWith("subagents")) return <IconNodes />;
  if (key.startsWith("skills")) return <IconSparkles />;
  if (key.startsWith("scheduler")) return <IconCalendar />;
  if (key.startsWith("channels")) return <IconSend />;
  if (key.startsWith("acp")) return <IconPlug />;
  if (key.startsWith("memory")) return <IconDatabase />;
  if (key.startsWith("media")) return <IconSparkles />;
  return <IconShield />;
}

export function IconMenu({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M4 7h16M4 12h16M4 17h16" />
    </Glyph>
  );
}

export function IconChat({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M20 4H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h3v4l5-4h8a1 1 0 0 0 1-1V5a1 1 0 0 0-1-1Z" />
    </Glyph>
  );
}

export function IconPulse({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M3 12h4l3-8 4 16 3-8h4" />
    </Glyph>
  );
}

export function IconClock({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 3" />
    </Glyph>
  );
}

export function IconBook({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M12 6c-2-1.5-5-2-8-2v14c3 0 6 .5 8 2 2-1.5 5-2 8-2V4c-3 0-6 .5-8 2Zm0 0v14" />
    </Glyph>
  );
}

export function IconSliders({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </Glyph>
  );
}

export function IconChart({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M4 4v16h16M8 16v-4M12 16V8M16 16v-6" />
    </Glyph>
  );
}

export function IconRepeat({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="m17 2 4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3" />
    </Glyph>
  );
}

export function IconUsers({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20c.5-3.5 3-5.5 6.5-5.5s6 2 6.5 5.5M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.8c2 .7 3.2 2.5 3.5 5.2" />
    </Glyph>
  );
}

export function IconSearch({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </Glyph>
  );
}

export function IconKeyboard({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <rect x="2.5" y="6" width="19" height="12" rx="2" />
      <path d="M6.5 10h.01M10.2 10h.01M13.8 10h.01M17.5 10h.01M8 14h8" />
    </Glyph>
  );
}
