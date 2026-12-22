/** Shows local time; hover reveals the exact recorded value. */
export function Timestamp({ value }: { value: string }) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return <span>{value || "Unknown time"}</span>;
  const today = date.toDateString() === new Date().toDateString();
  return (
    <time dateTime={value} title={value}>
      {today
        ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        : date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}
    </time>
  );
}
