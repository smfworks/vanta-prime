/** Plain-language descriptions of common cron expressions. */

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const MONTH_NAMES = MONTHS.map((month) => month.slice(0, 3).toLowerCase());

export const CRON_PRESETS: ReadonlyArray<{ label: string; expr: string }> = [
  { label: "Every hour", expr: "0 * * * *" },
  { label: "Every day at 02:00", expr: "0 2 * * *" },
  { label: "Weekdays at 09:00", expr: "0 9 * * 1-5" },
  { label: "Mondays at 08:00", expr: "0 8 * * 1" },
  { label: "First day of the month at 06:00", expr: "0 6 1 * *" },
];

export type CronDescription =
  | { kind: "described"; text: string }
  /** Possibly valid, but too unusual to put into words safely. */
  | { kind: "custom" }
  | { kind: "invalid"; reason: string };

interface Field {
  all: boolean;
  /** Set for a step over the whole range, such as every 15 minutes. */
  step: number | null;
  values: number[];
}

function parseField(
  raw: string,
  min: number,
  max: number,
  names: readonly string[] = []
): Field | null {
  const toNumber = (text: string): number | null => {
    const named = names.indexOf(text.toLowerCase());
    if (named >= 0) return named + (names === MONTH_NAMES ? 1 : 0);
    return /^\d+$/.test(text) && Number(text) >= min && Number(text) <= max ? Number(text) : null;
  };
  if (raw === "*") return { all: true, step: null, values: [] };
  const whole = /^\*\/(\d+)$/.exec(raw);
  if (whole) {
    const step = Number(whole[1]);
    return step >= 1 && step <= max ? { all: step === 1, step, values: [] } : null;
  }
  const values = new Set<number>();
  for (const part of raw.split(",")) {
    const match = /^([a-z0-9]+)(?:-([a-z0-9]+))?(?:\/(\d+))?$/i.exec(part);
    if (!match) return null;
    const from = toNumber(match[1]!);
    const to = match[2] === undefined ? from : toNumber(match[2]);
    const step = match[3] === undefined ? 1 : Number(match[3]);
    if (from === null || to === null || to < from || step < 1) return null;
    // A step after a single value has no agreed meaning.
    if (match[3] !== undefined && match[2] === undefined) return null;
    for (let value = from; value <= to; value += step) values.add(value);
  }
  return { all: false, step: null, values: [...values].sort((a, b) => a - b) };
}

const pad = (value: number): string => String(value).padStart(2, "0");

function joinWords(words: string[]): string {
  if (words.length < 2) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

function daysOfWeek(values: number[]): string {
  // Cron accepts both 0 and 7 for Sunday. Weeks read better starting on Monday.
  const days = [...new Set(values.map((day) => day % 7))].sort(
    (a, b) => ((a + 6) % 7) - ((b + 6) % 7)
  );
  if (days.length === 7) return "Every day";
  if (days.join() === "1,2,3,4,5") return "Monday to Friday";
  if (days.join() === "6,0") return "Every Saturday and Sunday";
  return `Every ${joinWords(days.map((day) => DAYS[day]!))}`;
}

const NICKNAMES: Record<string, string> = {
  "@hourly": "0 * * * *",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@weekly": "0 0 * * 0",
  "@monthly": "0 0 1 * *",
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
};

export function describeCron(expression: string, timezone = "UTC"): CronDescription {
  const trimmed = expression.trim();
  const parts = (NICKNAMES[trimmed.toLowerCase()] ?? trimmed).split(/\s+/);
  if (!trimmed) return { kind: "invalid", reason: "Enter a schedule." };
  // The scheduler also accepts seconds, and symbols such as L and #.
  if (parts.length === 6 || parts.length === 7 || /[L#W?+]/.test(trimmed))
    return { kind: "custom" };
  if (parts.length !== 5) {
    return {
      kind: "invalid",
      reason: "A schedule has five parts: minute, hour, day of month, month and day of week.",
    };
  }
  const minute = parseField(parts[0]!, 0, 59);
  const hour = parseField(parts[1]!, 0, 23);
  const day = parseField(parts[2]!, 1, 31);
  const month = parseField(parts[3]!, 1, 12, MONTH_NAMES);
  const weekday = parseField(parts[4]!, 0, 7, DAY_NAMES);
  const names = ["minute", "hour", "day of month", "month", "day of week"];
  const broken = [minute, hour, day, month, weekday].indexOf(null);
  if (broken >= 0) {
    return { kind: "invalid", reason: `“${parts[broken]}” is not a valid ${names[broken]}.` };
  }
  return sentence(minute!, hour!, day!, month!, weekday!, timezone) ?? { kind: "custom" };
}

function sentence(
  minute: Field,
  hour: Field,
  day: Field,
  month: Field,
  weekday: Field,
  timezone: string
): CronDescription | null {
  const described = (text: string): CronDescription => ({ kind: "described", text });
  const everyDay = day.all && month.all && weekday.all;

  if (everyDay && hour.all) {
    if (minute.all) return described("Every minute");
    // A step that does not divide the hour leaves an uneven gap, so do not claim one.
    if (minute.step)
      return 60 % minute.step === 0 ? described(`Every ${minute.step} minutes`) : null;
    if (minute.values.length > 1) return null;
    return described(
      minute.values[0] === 0
        ? "Every hour, on the hour"
        : `Every hour, at ${minute.values[0]} minutes past`
    );
  }
  if (minute.all || minute.step || minute.values.length !== 1) return null;
  const at = minute.values[0]!;
  if (everyDay && hour.step) {
    if (24 % hour.step !== 0) return null;
    return described(`Every ${hour.step} hours, at ${at} minutes past (${timezone})`);
  }
  if (hour.all || hour.step || hour.values.length > 4) return null;
  const time = `at ${joinWords(hour.values.map((value) => `${pad(value)}:${pad(at)}`))} (${timezone})`;

  if (everyDay) return described(`Every day ${time}`);
  if (day.all && month.all && !weekday.step)
    return described(`${daysOfWeek(weekday.values)} ${time}`);
  // With both a date and a weekday set, cron runs on either one, which surprises people.
  if (!weekday.all || day.all || day.step || day.values.length > 4 || month.step) return null;
  const dates = joinWords(day.values.map(String));
  if (month.all) return described(`On day ${dates} of every month ${time}`);
  return described(
    `On day ${dates} of ${joinWords(month.values.map((value) => MONTHS[value - 1]!))} ${time}`
  );
}
