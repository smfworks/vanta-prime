/** Plain relative time, such as "5 min ago". Older than a week falls back to a date. */
export function relativeTime(date: Date, now = new Date()): string {
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return days === 1 ? "yesterday" : `${days} days ago`;
  return date.toLocaleDateString([], { dateStyle: "medium" });
}

/** Shows local time; hover reveals the exact recorded value. */
export function Timestamp({ value, relative = false }: { value: string; relative?: boolean }) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return <span>{value || "Unknown time"}</span>;
  const today = date.toDateString() === new Date().toDateString();
  return (
    <time dateTime={value} title={value}>
      {relative
        ? relativeTime(date)
        : today
          ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
          : date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}
    </time>
  );
}
