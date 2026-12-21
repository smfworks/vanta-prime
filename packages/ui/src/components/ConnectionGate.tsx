import { Backdrop } from "./primitives.js";
import { IconArrowRight, IconKey, IconLock } from "./icons.js";

export function ConnectionGate({
  tokenInput,
  onTokenInput,
  onSubmit,
}: {
  tokenInput: string;
  onTokenInput: (value: string) => void;
  onSubmit: (token: string) => void;
}) {
  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-vp-void p-5 text-vp-text">
      <Backdrop />
      <div className="relative z-10 w-full max-w-md">
        <div className="mb-8 flex flex-col items-center text-center">
          <div className="relative mb-5">
            <div className="vp-hero-halo absolute -inset-6 rounded-full" />
            <div className="vp-orb-sm relative h-14 w-14 rounded-full" />
          </div>
          <div className="text-[10px] font-semibold uppercase tracking-[0.32em] text-vp-electric">
            SMF Works
          </div>
          <h1 className="mt-2 text-3xl font-semibold tracking-[-0.04em]">
            Vanta{" "}
            <span className="bg-gradient-to-r from-vp-electric to-vp-deep bg-clip-text text-transparent">
              Prime
            </span>
          </h1>
          <p className="mt-2 max-w-sm text-sm leading-6 text-vp-muted">
            Local-first agent operations, sealed behind a bearer token.
          </p>
        </div>

        <form
          className="vp-panel vp-panel-electric vp-panel-top-line rounded-2xl p-6"
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit(tokenInput.trim());
          }}
        >
          <div className="mb-5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-vp-electric/30 bg-vp-electric/10 text-vp-electric">
                <IconLock />
              </span>
              <div>
                <div className="text-sm font-semibold">Connect to gateway</div>
                <div className="font-mono text-[10px] text-vp-muted">127.0.0.1:4110</div>
              </div>
            </div>
            <span className="rounded-full border border-vp-border bg-vp-void/60 px-2 py-1 font-mono text-[9px] uppercase tracking-wider text-vp-muted">
              local
            </span>
          </div>

          <label
            className="block text-[10px] font-semibold uppercase tracking-[0.18em] text-vp-muted"
            htmlFor="gateway-token"
          >
            Gateway bearer token
          </label>
          <div className="relative mt-2">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-vp-muted/60">
              <IconKey />
            </span>
            <input
              id="gateway-token"
              type="password"
              value={tokenInput}
              onChange={(e) => onTokenInput(e.target.value)}
              placeholder="Paste gateway token"
              className="vp-control w-full rounded-xl py-3 pl-10 pr-3 text-sm"
            />
          </div>
          <p className="mt-3 text-xs leading-5 text-vp-muted">
            Read it from{" "}
            <code className="rounded bg-vp-void px-1.5 py-0.5 font-mono text-[11px] text-vp-electric">
              workspace/.gateway-token
            </code>{" "}
            or set{" "}
            <code className="rounded bg-vp-void px-1.5 py-0.5 font-mono text-[11px] text-vp-muted">
              VANTA_GATEWAY_TOKEN
            </code>
            {"."}
          </p>
          <button
            type="submit"
            disabled={!tokenInput.trim()}
            className="vp-button-primary mt-5 flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold disabled:cursor-not-allowed"
          >
            Open console <IconArrowRight className="h-4 w-4" />
          </button>
        </form>

        <div className="mt-6 flex items-center justify-center gap-4 text-[10px] font-mono uppercase tracking-[0.16em] text-vp-muted/70">
          <span className="flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-vp-verified" /> local-first
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-vp-electric" /> secure
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-vp-warn" /> auditable
          </span>
        </div>
      </div>
    </div>
  );
}
