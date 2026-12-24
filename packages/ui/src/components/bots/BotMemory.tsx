import { useEffect, useState } from "react";
import { useResource } from "./useResource.js";
import { useBots } from "./BotPlatformProvider.js";
export function BotMemory({ botId }: { botId: string }) {
  const { client } = useBots()!;
  const { data, run, busy, feedback } = useResource<{ memory: string; sessions: number }>(
    botId,
    "botContext.summary"
  );
  const [sessions, set] = useState<{ sessionId: string; title: string }[]>([]),
    [sessionId, select] = useState(""),
    [content, edit] = useState("");
  useEffect(() => {
    client
      .call<{ sessions: typeof sessions }>("botSessions.list", { botId })
      .then((v) => set(v.sessions))
      .catch(() => set([]));
  }, [client, botId]);
  return (
    <fieldset disabled={busy}>
      <legend>Memory · {data?.sessions} sessions</legend>
      <pre>{data?.memory || "No memory yet."}</pre>
      <label>
        Conversation
        <select value={sessionId} onChange={(e) => select(e.target.value)}>
          <option value="">Choose a conversation</option>
          {sessions.map((s) => (
            <option key={s.sessionId} value={s.sessionId}>
              {s.title || s.sessionId}
            </option>
          ))}
        </select>
      </label>
      <label>
        Memory note
        <textarea value={content} onChange={(e) => edit(e.target.value)} />
      </label>
      <button
        disabled={!sessionId || !content.trim()}
        onClick={() => run("studio.note", { sessionId, content }, true)}
      >
        Add note
      </button>
      {feedback}
    </fieldset>
  );
}
