import { useEffect, useRef, useState } from "react";
import { announcement } from "../../accessibility.js";

export function LiveStatus({ state }: { state?: string }) {
  const previous = useRef(state);
  const [message, setMessage] = useState({ text: "", urgent: false });
  useEffect(() => {
    const before = previous.current;
    previous.current = state;
    if (before === state) return;
    const restored = before === "offline" || before === "reconnecting";
    const active = before === "running" || before === "waiting";
    const terminal = state === "completed" || state === "cancelled" || state === "failed";
    const silent = (state === "online" && !restored) || (terminal && !active);
    setMessage({
      text: silent ? "" : announcement(state),
      urgent: state === "offline" || state === "reconnecting" || state === "failed",
    });
  }, [state]);
  return (
    <div className="sr-only">
      <span aria-live="polite">{message.urgent ? "" : message.text}</span>
      <span aria-live="assertive">{message.urgent ? message.text : ""}</span>
    </div>
  );
}
