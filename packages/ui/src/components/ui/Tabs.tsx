import { useId, useRef, type KeyboardEvent, type ReactNode } from "react";

export interface TabItem<T extends string> {
  id: T;
  label: string;
}

/** Where an arrow key, Home or End moves from here. Null means the key is not for the tabs. */
export function nextTabIndex(key: string, index: number, count: number): number | null {
  switch (key) {
    case "ArrowRight":
      return (index + 1) % count;
    case "ArrowLeft":
      return (index - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

/** The row of tabs. Give TabPanel the same idBase, so each names the other. */
export function TabList<T extends string>({
  idBase,
  label,
  value,
  tabs,
  onChange,
}: {
  idBase: string;
  label: string;
  value: T;
  tabs: ReadonlyArray<TabItem<T>>;
  onChange: (value: T) => void;
}) {
  const list = useRef<HTMLDivElement | null>(null);

  function onKeyDown(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const index = tabs.findIndex((tab) => tab.id === value);
    const next = nextTabIndex(event.key, index, tabs.length);
    if (next === null) return;
    event.preventDefault();
    onChange(tabs[next]!.id);
    list.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  }

  return (
    <div
      ref={list}
      role="tablist"
      aria-label={label}
      onKeyDown={onKeyDown}
      className="flex min-w-0 flex-wrap gap-1"
    >
      {tabs.map((tab) => {
        const selected = tab.id === value;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`${idBase}-tab-${tab.id}`}
            aria-selected={selected}
            // Only the open panel exists, so only its tab can point to one.
            aria-controls={selected ? `${idBase}-panel` : undefined}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(tab.id)}
            className={`cursor-pointer rounded-md px-3 py-1.5 text-xs font-medium ${
              selected
                ? "bg-vp-fill text-vp-text shadow-[inset_0_-2px_0_var(--vp-accent)]"
                : "text-vp-muted hover:text-vp-text"
            }`}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

export function TabPanel({
  idBase,
  value,
  className,
  children,
}: {
  idBase: string;
  value: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      role="tabpanel"
      id={`${idBase}-panel`}
      aria-labelledby={`${idBase}-tab-${value}`}
      tabIndex={0}
      className={className}
    >
      {children}
    </div>
  );
}

/** A tab row with its panel. Children are the content of the selected tab. */
export function Tabs<T extends string>({
  label,
  value,
  tabs,
  onChange,
  actions,
  children,
}: {
  label: string;
  value: T;
  tabs: ReadonlyArray<TabItem<T>>;
  onChange: (value: T) => void;
  /** Controls shown at the end of the tab row. */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const idBase = useId();
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-vp-border pb-2">
        <TabList idBase={idBase} label={label} value={value} tabs={tabs} onChange={onChange} />
        {actions}
      </div>
      <TabPanel idBase={idBase} value={value}>
        {children}
      </TabPanel>
    </div>
  );
}
