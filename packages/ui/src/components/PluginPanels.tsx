import { useEffect, useRef, useState } from "react";
import type { GatewayClient } from "../gateway.js";
import {
  PLUGIN_UI_BRIDGE_TYPE,
  isAllowedPluginBridgeSource,
  isPluginBridgeMessage,
  pluginPanelSandbox,
  type PluginUiPanelContentShape,
  type PluginUiPanelShape,
} from "../pluginUi.js";
import { IconPlug, IconRefresh } from "./icons.js";
import { SectionTitle } from "./primitives.js";

function SandboxedPluginFrame({
  panel,
  client,
}: {
  panel: PluginUiPanelContentShape;
  client: GatewayClient | null;
}) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [height, setHeight] = useState(280);

  useEffect(() => {
    function onMessage(event: MessageEvent): void {
      const iframeWindow = iframeRef.current?.contentWindow;
      if (!isAllowedPluginBridgeSource(event, iframeWindow)) return;
      if (!isPluginBridgeMessage(event.data)) return;
      if (event.data.pluginId !== panel.pluginId || event.data.panelId !== panel.id) {
        return;
      }
      void (async () => {
        try {
          const response = await client?.request<{
            ok: boolean;
            result?: Record<string, unknown>;
            error?: string;
          }>("plugins.ui.message", {
            pluginId: panel.pluginId,
            panelId: panel.id,
            method: event.data.method,
            params: event.data.params,
          });
          iframeWindow?.postMessage(
            {
              type: `${PLUGIN_UI_BRIDGE_TYPE}.result`,
              id: event.data.id ?? null,
              ok: response?.ok === true,
              result: response?.result ?? null,
              error: response?.error ?? null,
            },
            "*"
          );
          if (
            event.data.method === "panel.resize" &&
            typeof response?.result?.height === "number"
          ) {
            setHeight(response.result.height);
          }
        } catch (err: unknown) {
          iframeWindow?.postMessage(
            {
              type: `${PLUGIN_UI_BRIDGE_TYPE}.result`,
              id: event.data.id ?? null,
              ok: false,
              error: err instanceof Error ? err.message : "Bridge request failed",
            },
            "*"
          );
        }
      })();
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [client, panel.id, panel.pluginId]);

  return (
    <iframe
      ref={iframeRef}
      title={panel.title}
      data-plugin-panel={`${panel.pluginId}:${panel.id}`}
      sandbox={pluginPanelSandbox()}
      srcDoc={panel.html}
      className="w-full rounded-2xl border border-vp-border/70 bg-vp-void"
      style={{ height }}
    />
  );
}

export function PluginPanels({
  panels,
  client,
  onRefresh,
}: {
  panels: PluginUiPanelContentShape[];
  client: GatewayClient | null;
  onRefresh: () => void;
}) {
  return (
    <section id="plugins" className="vp-panel rounded-3xl p-5">
      <div className="mb-4 flex items-center justify-between gap-3">
        <SectionTitle
          icon={<IconPlug />}
          kicker="Extensions"
          title="Plugin panels"
          meta="Sandboxed frames, no gateway token"
        />
        <button
          type="button"
          className="vp-button-ghost inline-flex items-center gap-2 rounded-xl px-3 py-2 text-xs"
          onClick={onRefresh}
        >
          <IconRefresh />
          Refresh
        </button>
      </div>
      {panels.length === 0 ? (
        <p className="text-sm text-vp-muted">No active plugin UI panels.</p>
      ) : (
        <div className="space-y-4">
          {panels.map((panel) => (
            <article
              key={`${panel.pluginId}:${panel.id}`}
              className="rounded-2xl border border-vp-border/60 p-4"
            >
              <div className="mb-3 flex items-baseline justify-between gap-3">
                <h3 className="text-sm font-semibold text-vp-text">{panel.title}</h3>
                <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-vp-muted">
                  {panel.pluginId}
                </span>
              </div>
              <SandboxedPluginFrame panel={panel} client={client} />
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

export type { PluginUiPanelShape };
