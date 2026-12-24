import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useBots } from "./bots/BotPlatformProvider.js";
import { botCommands } from "../consoleCommands.js";
import { filterCommands, type Command } from "../commands.js";
import { IconSearch } from "./icons.js";
import { Badge } from "./primitives.js";
import { Kbd } from "./ui/Kbd.js";
import { keepTabInside, useModalDialog } from "./ui/useModalDialog.js";

/**
 * A searchable list of everything the console can open or do. Focus stays in the
 * search box; the arrow keys move the active option, which screen readers follow
 * through aria-activedescendant.
 */
export function CommandPalette({
  commands,
  onClose,
  onRun,
}: {
  commands: readonly Command[];
  onClose: () => void;
  /** Closes the palette first, so the command can move focus or open a dialog. */
  onRun: (command: Command) => void;
}) {
  const dialog = useRef<HTMLDialogElement | null>(null);
  const id = useId();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  useModalDialog(dialog);

  const bots = useBots()?.bots;
  const sections = useMemo(
    () => filterCommands(bots ? [...commands, ...botCommands(bots)] : commands, query),
    [commands, query, bots]
  );
  const found = sections.flatMap((section) => section.commands);
  // The list can shrink while the palette is open, for example when a chat is removed.
  const index = Math.min(active, found.length - 1);
  const optionId = (command: Command): string => `${id}-${command.id}`;
  const current = found[index];

  useEffect(() => {
    if (current) document.getElementById(optionId(current))?.scrollIntoView({ block: "nearest" });
  }, [current?.id]);

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.nativeEvent.isComposing) return;
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && found.length > 0) {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((index + step + found.length) % found.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (current) onRun(current);
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-label="Command palette"
      onKeyDown={keepTabInside}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={() => {
        // Browsers may force a modal shut on repeated Escape.
        if (!dialog.current?.open) onClose();
      }}
      onClick={(event) => {
        // Only the backdrop reports the dialog itself as the target.
        if (event.target === dialog.current) onClose();
      }}
      className="mx-auto mt-[12vh] mb-auto w-[min(40rem,calc(100vw-1.5rem))] max-w-none overflow-hidden rounded-[var(--vp-dialog-radius)] border border-vp-border bg-vp-elevated p-0 text-vp-text shadow-vp-raised backdrop:bg-vp-scrim/60"
    >
      <div className="flex items-center gap-3 border-b-2 border-vp-border px-4 focus-within:border-vp-electric">
        <IconSearch className="h-4 w-4 shrink-0 text-vp-muted" />
        <input
          type="text"
          role="combobox"
          aria-label="Search commands"
          aria-expanded={found.length > 0}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={current ? optionId(current) : undefined}
          autoComplete="off"
          spellCheck={false}
          value={query}
          placeholder="Search views, chats and actions"
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
          className="vp-focus-quiet h-13 min-w-0 flex-1 bg-transparent text-base text-vp-text"
        />
        <Kbd>Esc</Kbd>
      </div>
      <div
        id={`${id}-list`}
        role="listbox"
        aria-label="Commands"
        className="vp-scroll max-h-[min(26rem,56dvh)] overflow-y-auto p-2"
      >
        {sections.map((section) => (
          <div key={section.group} role="group" aria-label={section.group} className="pb-1">
            <div aria-hidden="true" className="px-3 pt-2 pb-1 text-xs font-medium text-vp-muted">
              {section.group}
            </div>
            {section.commands.map((command) => {
              const selected = command === current;
              return (
                <div
                  key={command.id}
                  id={optionId(command)}
                  role="option"
                  aria-selected={selected}
                  data-command={command.id}
                  onMouseMove={() => setActive(found.indexOf(command))}
                  onClick={() => onRun(command)}
                  className={`flex min-h-10 cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-sm ${
                    selected ? "bg-vp-electric/10 shadow-[inset_2px_0_0_var(--vp-accent)]" : ""
                  }`}
                >
                  <span className="min-w-0 truncate">{command.label}</span>
                  {command.hint ? (
                    <span className="shrink-0 text-xs text-vp-muted">{command.hint}</span>
                  ) : null}
                  <span className="ml-auto flex shrink-0 items-center gap-2">
                    {command.current ? <Badge tone="active">Current</Badge> : null}
                    {command.shortcut ? (
                      <span className="hidden sm:inline">
                        <Kbd>{command.shortcut}</Kbd>
                      </span>
                    ) : null}
                  </span>
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <p
        role="status"
        className={found.length === 0 ? "px-5 pb-6 text-center text-sm text-vp-muted" : "sr-only"}
      >
        {found.length === 0
          ? `Nothing matches “${query}”.`
          : `${found.length} result${found.length === 1 ? "" : "s"}`}
      </p>
    </dialog>
  );
}
