import type { DatePresetKey, PeriodKey, ShellUrlState } from "./types.js";

export const SHELL_TIME_ZONE = "Asia/Kolkata";

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function parseIsoDate(value: string): Date {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

export function formatIsoDate(value: Date): string {
  return `${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(
    value.getUTCDate(),
  )}`;
}

export function shiftIsoDate(value: string, days: number): string {
  const date = parseIsoDate(value);
  date.setUTCDate(date.getUTCDate() + days);
  return formatIsoDate(date);
}

function getTimeZoneParts(value: Date, timeZone: string) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    timeZone,
    year: "numeric",
  });

  return Object.fromEntries(
    formatter
      .formatToParts(value)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value]),
  ) as Record<"day" | "month" | "year", string>;
}

export function getLocalIsoDate(
  now: Date = new Date(),
  timeZone: string = SHELL_TIME_ZONE,
): string {
  const parts = getTimeZoneParts(now, timeZone);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function periodForDatePreset(datePreset: DatePresetKey): PeriodKey {
  switch (datePreset) {
    case "this-month":
      return "MTD";
    case "this-quarter":
      return "QTD";
    case "this-year":
      return "YTD";
    default:
      return "CUSTOM";
  }
}

export function createDefaultDateState(
  now: Date = new Date(),
): Pick<ShellUrlState, "datePreset" | "from" | "period" | "to"> {
  const todayIso = getLocalIsoDate(now);
  const today = parseIsoDate(todayIso);

  return {
    period: "MTD",
    datePreset: "this-month",
    from: formatIsoDate(
      new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1)),
    ),
    to: todayIso,
  };
}

export function getDatePresetRange(
  preset: DatePresetKey,
  referenceIso: string,
): Pick<ShellUrlState, "datePreset" | "from" | "period" | "to"> | null {
  const today = parseIsoDate(referenceIso);
  const year = today.getUTCFullYear();
  const month = today.getUTCMonth();
  const quarter = Math.floor(month / 3) * 3;

  switch (preset) {
    case "today":
      return {
        period: "CUSTOM",
        datePreset: preset,
        from: referenceIso,
        to: referenceIso,
      };
    case "yesterday": {
      const yesterday = shiftIsoDate(referenceIso, -1);
      return {
        period: "CUSTOM",
        datePreset: preset,
        from: yesterday,
        to: yesterday,
      };
    }
    case "last-7-days":
      return {
        period: "CUSTOM",
        datePreset: preset,
        from: shiftIsoDate(referenceIso, -6),
        to: referenceIso,
      };
    case "last-30-days":
      return {
        period: "CUSTOM",
        datePreset: preset,
        from: shiftIsoDate(referenceIso, -29),
        to: referenceIso,
      };
    case "this-month":
      return {
        period: "MTD",
        datePreset: preset,
        from: formatIsoDate(new Date(Date.UTC(year, month, 1))),
        to: referenceIso,
      };
    case "last-month":
      return {
        period: "CUSTOM",
        datePreset: preset,
        from: formatIsoDate(new Date(Date.UTC(year, month - 1, 1))),
        to: formatIsoDate(new Date(Date.UTC(year, month, 0))),
      };
    case "this-quarter":
      return {
        period: "QTD",
        datePreset: preset,
        from: formatIsoDate(new Date(Date.UTC(year, quarter, 1))),
        to: referenceIso,
      };
    case "this-year":
      return {
        period: "YTD",
        datePreset: preset,
        from: formatIsoDate(new Date(Date.UTC(year, 0, 1))),
        to: referenceIso,
      };
    default:
      return null;
  }
}

export function prettyDateRange(from: string, to: string): string {
  const start = parseIsoDate(from);
  const end = parseIsoDate(to);
  const format = (value: Date) =>
    `${value.getUTCDate()} ${value.toLocaleString("en-IN", {
      month: "short",
      timeZone: "UTC",
    })} ${value.getUTCFullYear()}`;

  if (from === to) {
    return format(start);
  }

  if (start.getUTCFullYear() === end.getUTCFullYear()) {
    return `${start.getUTCDate()} ${start.toLocaleString("en-IN", {
      month: "short",
      timeZone: "UTC",
    })} - ${format(end)}`;
  }

  return `${format(start)} - ${format(end)}`;
}

export function defaultPeriodForDatePreset(
  datePreset: DatePresetKey,
): PeriodKey {
  return periodForDatePreset(datePreset);
}
