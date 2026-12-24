import { useState, useEffect } from "react";
import type { BotMethod } from "../../types.js";
import { useBots } from "./BotPlatformProvider.js";
export function useResource<T>(botId: string, method: BotMethod) {
  const { client, refresh } = useBots()!;
  const [data, set] = useState<T>(),
    [error, fail] = useState(""),
    [result, show] = useState<unknown>(),
    [busy, wait] = useState(false);
  useEffect(() => {
    let live = true;
    client
      .call<T>(method, { botId })
      .then((v) => live && set(v))
      .catch((e) => live && fail(e.message));
    return () => {
      live = false;
    };
  }, [client, method, botId]);
  async function run(action: BotMethod, params: Record<string, unknown>, display = false) {
    wait(true);
    fail("");
    show(undefined);
    try {
      const response = await client.call(action, { ...params, botId });
      if (display) show(response);
      set(await client.call<T>(method, { botId }));
      refresh();
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  }
  return {
    data,
    run,
    busy,
    feedback: (
      <>
        {error && <p role="alert">{error}</p>}
        {result !== undefined && <pre role="status">{JSON.stringify(result, null, 2)}</pre>}
      </>
    ),
  };
}
