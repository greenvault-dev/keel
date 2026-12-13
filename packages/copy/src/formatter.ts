// The Formatter seam and its one implementation, over Intl. Relative and compact times read the
// injected clock, never the platform's.
import type { Clock } from "@keel-kit/base";
import { assertNever, InvariantError } from "@keel-kit/result/invariant";
import { formatCount } from "./intl.ts";
import { canonicalLocale } from "./locale.ts";

export const TIME_STYLES: readonly ["compact", "relative", "clock"] = [
  "compact",
  "relative",
  "clock",
] as const;
export type TimeStyle = (typeof TIME_STYLES)[number];

/**
 * How a list is joined. `and`: items that belong together, as the locale writes "a, b and c". `unit`: facts
 * read one after another, as the locale writes a list of measures ("a, b, c" in English), for an accessible
 * name made of parts.
 */
export const LIST_STYLES: readonly ["and", "unit"] = ["and", "unit"] as const;
export type ListStyle = (typeof LIST_STYLES)[number];

/** Dates, counts and lists in one locale. */
export interface Formatter {
  readonly locale: string;
  /**
   * `clock`: the time of day (`3:04 PM`, `15:04`). `compact`: the time of day today, else the day and
   * month this year, else the date with its year. `relative`: `now` under a minute, then minutes,
   * hours, days, weeks, months and years, rounded, with `yesterday` and `tomorrow` where the locale
   * has them.
   */
  time(d: Date, style: TimeStyle): string;
  /** A number with the locale's digits and grouping. */
  count(n: number): string;
  /** Items joined as the locale writes "a, b and c", or, with `style` "unit", a list of facts. */
  list(items: readonly string[], style?: ListStyle): string;
}

export interface FormatterOptions {
  /** The IANA time zone for calendar days and times of day. Default: the platform's. */
  readonly timeZone?: string;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function rounded(x: number): number {
  return Math.sign(x) * Math.round(Math.abs(x));
}

/** The relative unit and amount for a distance in milliseconds, positive into the future. */
function relativeParts(diff: number): [number, Intl.RelativeTimeFormatUnit] {
  if (Math.abs(diff) < MINUTE) return [0, "second"];
  const minutes = rounded(diff / MINUTE);
  if (Math.abs(minutes) < 60) return [minutes, "minute"];
  const hours = rounded(diff / HOUR);
  if (Math.abs(hours) < 24) return [hours, "hour"];
  const days = rounded(diff / DAY);
  if (Math.abs(days) < 7) return [days, "day"];
  if (Math.abs(days) < 30) return [rounded(days / 7), "week"];
  if (Math.abs(days) < 365) return [rounded(days / 30), "month"];
  return [rounded(days / 365), "year"];
}

/**
 * The only Formatter implementation. An invalid locale tag or time zone is a bug and throws an
 * InvariantError, as does formatting an invalid Date.
 */
export function createFormatter(
  locale: string,
  clock: Pick<Clock, "now">,
  o?: FormatterOptions,
): Formatter {
  if (canonicalLocale(locale) === undefined)
    throw new InvariantError(`createFormatter: "${locale}" is not a locale tag`);
  const zone = o?.timeZone === undefined ? {} : { timeZone: o.timeZone };
  let formats: {
    readonly day: Intl.DateTimeFormat;
    readonly clock: Intl.DateTimeFormat;
    readonly monthDay: Intl.DateTimeFormat;
    readonly date: Intl.DateTimeFormat;
  };
  try {
    formats = {
      day: new Intl.DateTimeFormat("en-US", {
        ...zone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }),
      clock: new Intl.DateTimeFormat(locale, { ...zone, hour: "numeric", minute: "2-digit" }),
      monthDay: new Intl.DateTimeFormat(locale, { ...zone, month: "short", day: "numeric" }),
      date: new Intl.DateTimeFormat(locale, {
        ...zone,
        year: "numeric",
        month: "short",
        day: "numeric",
      }),
    };
  } catch (cause) {
    throw new InvariantError(`createFormatter: unusable time zone "${o?.timeZone}"`, { cause });
  }
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const lists = {
    and: new Intl.ListFormat(locale, { type: "conjunction", style: "long" }),
    unit: new Intl.ListFormat(locale, { type: "unit", style: "short" }),
  } satisfies Record<ListStyle, Intl.ListFormat>;
  const calendar = (d: Date): { year: string; day: string } => {
    const parts = formats.day.formatToParts(d);
    const part = (t: Intl.DateTimeFormatPartTypes): string =>
      parts.find((p) => p.type === t)?.value ?? "";
    return { year: part("year"), day: `${part("year")}-${part("month")}-${part("day")}` };
  };
  return {
    locale,
    time(d, style) {
      if (Number.isNaN(d.getTime())) throw new InvariantError("Formatter.time: invalid Date");
      const now = clock.now();
      switch (style) {
        case "clock":
          return formats.clock.format(d);
        case "relative": {
          const [amount, unit] = relativeParts(d.getTime() - now);
          return relative.format(amount, unit);
        }
        case "compact": {
          const at = calendar(d);
          const today = calendar(new Date(now));
          if (at.day === today.day) return formats.clock.format(d);
          return at.year === today.year ? formats.monthDay.format(d) : formats.date.format(d);
        }
        default:
          return assertNever(style, "TimeStyle");
      }
    },
    count: (n) => formatCount(locale, n),
    list(items, style = "and") {
      switch (style) {
        case "and":
        case "unit":
          return lists[style].format(items);
        default:
          return assertNever(style, "ListStyle");
      }
    },
  };
}
