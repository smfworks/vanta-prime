import { useState } from "react";
import {
  isLocalGateway,
  isServedByGateway,
  normalizeGatewayAddress,
  type GatewayConnectionError,
} from "../gateway.js";
import { IconArrowRight } from "./icons.js";
import { Badge, Button } from "./primitives.js";

function ConnectionProblem({
  error,
  gateway,
}: {
  error: GatewayConnectionError;
  gateway: string;
}) {
  if (error.kind === "unauthorized") {
    return (
      <>
        <p className="font-semibold">The gateway rejected this token (401)</p>
        <p className="mt-1 text-vp-muted">
          The gateway is running, but this is not its current token. Copy the token again and
          retry.
        </p>
      </>
    );
  }
  return (
    <>
      <p className="font-semibold">{error.message}</p>
      <p className="mt-1 text-vp-muted">Check both of these, then retry:</p>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-vp-muted">
        <li>
          The gateway is running and reachable at{" "}
          <span className="break-all font-mono text-xs text-vp-text">{gateway}</span>.
        </li>
        <li>
          The gateway allows this page&apos;s origin,{" "}
          <span className="break-all font-mono text-xs text-vp-text">
            {window.location.origin}
          </span>
          . Loopback origins are always allowed; add others to{" "}
          <span className="font-mono text-xs text-vp-text">VANTA_ALLOWED_ORIGINS</span>.
        </li>
        {isServedByGateway(document) &&
        !isLocalGateway(gateway) &&
        gateway !== window.location.origin ? (
          <li>
            A console served by a gateway only connects to that gateway or to others on this
            computer. For a remote gateway, open its own address instead.
          </li>
        ) : null}
      </ul>
    </>
  );
}

export function ConnectionGate({
  gateway,
  initialToken,
  connecting,
  error,
  onConnect,
}: {
  /** The resolved address that will be, or was, used. */
  gateway: string;
  initialToken: string;
  connecting: boolean;
  error: GatewayConnectionError | null;
  onConnect: (gateway: string, token: string) => void;
}) {
  const [token, setToken] = useState(initialToken);
  const [address, setAddress] = useState(gateway);
  const resolved = normalizeGatewayAddress(address);

  return (
    <div className="vp-connect-glow flex min-h-dvh items-center justify-center bg-vp-void p-4 text-vp-text">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center justify-center gap-3">
          <div
            aria-hidden="true"
            className="vp-mark h-9 w-9 rounded-full shadow-[0_0_24px_var(--vp-accent)]"
          />
          <h1 className="text-2xl font-semibold">Vanta Prime</h1>
        </div>

        <form
          className="vp-panel space-y-4 rounded-[14px] p-6"
          onSubmit={(event) => {
            event.preventDefault();
            if (resolved && token.trim() && !connecting) onConnect(resolved, token.trim());
          }}
        >
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">Connect to gateway</h2>
            {resolved ? (
              <Badge>{isLocalGateway(resolved) ? "Local" : "Remote"}</Badge>
            ) : null}
          </div>

          <div>
            <label className="block text-sm font-medium" htmlFor="gateway-address">
              Gateway address
            </label>
            <input
              id="gateway-address"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              spellCheck={false}
              autoCapitalize="none"
              aria-invalid={!resolved}
              aria-describedby="gateway-address-help"
              className="vp-control mt-1.5 w-full rounded-md px-3 py-2.5 font-mono text-sm"
            />
            <p id="gateway-address-help" className="mt-1.5 text-xs text-vp-muted">
              {resolved
                ? "Remembered in this browser after you connect."
                : "Enter an address such as http://127.0.0.1:18789."}
            </p>
          </div>

          <div>
            <label className="block text-sm font-medium" htmlFor="gateway-token">
              Gateway token
            </label>
            <input
              id="gateway-token"
              type="password"
              autoComplete="off"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              placeholder="Paste gateway token"
              className="vp-control mt-1.5 w-full rounded-md px-3 py-2.5 text-sm"
            />
            <div className="mt-1.5 space-y-1 text-xs text-vp-muted">
              <p>
                Run <code className="font-mono text-vp-text">vanta console</code> to sign in
                without pasting. Or find the token in{" "}
                <code className="font-mono text-vp-text">~/.vanta-prime/gateway.token</code> on the
                machine running the gateway.
              </p>
              <p>
                Started the gateway directly, without the CLI? Look in{" "}
                <code className="font-mono text-vp-text">.gateway-token</code> inside its workspace
                folder, or use the{" "}
                <code className="font-mono text-vp-text">VANTA_GATEWAY_TOKEN</code> you set.
              </p>
            </div>
          </div>

          {error && !connecting ? (
            <div
              role="alert"
              data-connection-error={error.kind}
              className="rounded-md border border-vp-block/40 bg-vp-block/10 px-4 py-3 text-sm"
            >
              <ConnectionProblem error={error} gateway={gateway} />
            </div>
          ) : null}

          <Button
            type="submit"
            variant="primary"
            disabled={connecting || !resolved || !token.trim()}
            className="w-full py-2.5"
          >
            {connecting ? (
              "Connecting…"
            ) : error ? (
              "Retry"
            ) : (
              <>
                Open console <IconArrowRight className="h-4 w-4" />
              </>
            )}
          </Button>
        </form>
      </div>
    </div>
  );
}
