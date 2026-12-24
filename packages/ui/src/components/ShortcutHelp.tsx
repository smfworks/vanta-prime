import { useBots } from "./bots/BotPlatformProvider.js";
import { shortcutHelp } from "../commands.js";
import { Button } from "./primitives.js";
import { Dialog } from "./ui/Dialog.js";
import { Kbd } from "./ui/Kbd.js";

export function ShortcutHelp({ modifier, onClose }: { modifier: string; onClose: () => void }) {
  return (
    <Dialog title="Keyboard shortcuts" size="lg" onClose={onClose}>
      {useBots() && <p>Switch bot · {modifier}+Shift+B</p>}
      <p className="mt-1 text-sm text-vp-muted">
        Single keys do nothing while you type or while a dialog is open.
      </p>
      <div className="mt-5 grid gap-6 sm:grid-cols-2">
        {shortcutHelp(modifier).map((section) => (
          <section key={section.title} aria-label={section.title}>
            <h3 className="mb-2 text-sm font-semibold">{section.title}</h3>
            <dl className="space-y-2 text-sm">
              {section.items.map((item) => (
                <div key={item.label} className="flex flex-wrap items-center justify-between gap-2">
                  <dt className="text-vp-muted">{item.label}</dt>
                  <dd className="flex shrink-0 items-center gap-1">
                    {item.keys.map((key) => (
                      <Kbd key={key}>{key}</Kbd>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <p className="mt-5 text-sm text-vp-muted">
        Approvals have no shortcut. Move to a request, then press its Approve or Deny button.
      </p>
      <div className="mt-6 flex justify-end">
        <Button autoFocus onClick={onClose}>
          Close
        </Button>
      </div>
    </Dialog>
  );
}
