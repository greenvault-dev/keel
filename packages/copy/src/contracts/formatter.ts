// The Formatter contract: the en and de outputs pinned on fixed dates. The time zone is fixed per case,
// so the cases read the same on every machine.
import { type Contract, type ContractCase, defineContract } from "@keel-kit/contract-kit";
import type { Formatter } from "../formatter.ts";

/** Builds a formatter for a locale whose clock reads `nowMs`, in the given time zone. */
export type FormatterFactory = (
  locale: string,
  nowMs: number,
  o: { readonly timeZone: string },
) => Formatter;

/** 2026-03-05 15:04 UTC, a Thursday. */
const NOW = Date.UTC(2026, 2, 5, 15, 4);
const UTC = { timeZone: "UTC" } as const;
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const at = (offsetMs: number): Date => new Date(NOW + offsetMs);

/** One pinned output per locale. */
interface Pin {
  readonly label: string;
  readonly run: (f: Formatter) => string;
  readonly en: string;
  readonly de: string;
}

function pinned(name: string, pins: readonly Pin[]): ContractCase<FormatterFactory> {
  return {
    name,
    run(make, ctx) {
      for (const locale of ["en", "de"] as const) {
        const f = make(locale, NOW, UTC);
        for (const pin of pins) ctx.equal(pin.run(f), pin[locale], `${locale} ${pin.label}`);
      }
    },
  };
}

export const formatterContract: Contract<FormatterFactory> = defineContract<FormatterFactory>(
  "formatter",
  [
    {
      name: "reports the locale it was made for",
      run(make, ctx) {
        ctx.equal(make("de", NOW, UTC).locale, "de", "locale");
        ctx.equal(make("en-GB", NOW, UTC).locale, "en-GB", "locale");
      },
    },
    pinned("clock is the time of day", [
      { label: "afternoon", run: (f) => f.time(at(0), "clock"), en: "3:04 PM", de: "15:04" },
      {
        label: "morning",
        run: (f) => f.time(at(-5 * HOUR - 34 * MINUTE), "clock"),
        en: "9:30 AM",
        de: "9:30",
      },
    ]),
    pinned("compact is the time today, the day this year, the date before", [
      {
        label: "today",
        run: (f) => f.time(at(-5 * HOUR - 34 * MINUTE), "compact"),
        en: "9:30 AM",
        de: "9:30",
      },
      {
        label: "this year",
        run: (f) => f.time(new Date(Date.UTC(2026, 0, 9, 12)), "compact"),
        en: "Jan 9",
        de: "9. Jan.",
      },
      {
        label: "an earlier year",
        run: (f) => f.time(new Date(Date.UTC(2025, 11, 24, 12)), "compact"),
        en: "Dec 24, 2025",
        de: "24. Dez. 2025",
      },
    ]),
    {
      name: "compact finds calendar days in the formatter's time zone",
      run(make, ctx) {
        // 15:30 UTC on March 5 is already March 6 in Tokyo; 14:00 UTC is still March 5 there.
        const now = Date.UTC(2026, 2, 5, 15, 30);
        const d = new Date(Date.UTC(2026, 2, 5, 14, 0));
        ctx.equal(make("en", now, UTC).time(d, "compact"), "2:00 PM", "UTC");
        ctx.equal(make("en", now, { timeZone: "Asia/Tokyo" }).time(d, "compact"), "Mar 5", "Tokyo");
      },
    },
    pinned("relative is now under a minute, either way", [
      {
        label: "30 s ago",
        run: (f) => f.time(at(-30 * SECOND), "relative"),
        en: "now",
        de: "jetzt",
      },
      { label: "in 30 s", run: (f) => f.time(at(30 * SECOND), "relative"), en: "now", de: "jetzt" },
    ]),
    pinned("relative counts minutes, hours and days", [
      {
        label: "5 min ago",
        run: (f) => f.time(at(-5 * MINUTE), "relative"),
        en: "5 minutes ago",
        de: "vor 5 Minuten",
      },
      {
        label: "in 3 h",
        run: (f) => f.time(at(3 * HOUR), "relative"),
        en: "in 3 hours",
        de: "in 3 Stunden",
      },
      {
        label: "1 day ago",
        run: (f) => f.time(at(-DAY), "relative"),
        en: "yesterday",
        de: "gestern",
      },
      { label: "in 1 day", run: (f) => f.time(at(DAY), "relative"), en: "tomorrow", de: "morgen" },
      {
        label: "3 days ago",
        run: (f) => f.time(at(-3 * DAY), "relative"),
        en: "3 days ago",
        de: "vor 3 Tagen",
      },
    ]),
    pinned("relative counts weeks, months and years", [
      {
        label: "14 days ago",
        run: (f) => f.time(at(-14 * DAY), "relative"),
        en: "2 weeks ago",
        de: "vor 2 Wochen",
      },
      {
        label: "60 days ago",
        run: (f) => f.time(at(-60 * DAY), "relative"),
        en: "2 months ago",
        de: "vor 2 Monaten",
      },
      {
        label: "800 days ago",
        run: (f) => f.time(at(-800 * DAY), "relative"),
        en: "2 years ago",
        de: "vor 2 Jahren",
      },
    ]),
    pinned("count groups digits as the locale does", [
      { label: "zero", run: (f) => f.count(0), en: "0", de: "0" },
      { label: "large", run: (f) => f.count(1_234_567.5), en: "1,234,567.5", de: "1.234.567,5" },
    ]),
    pinned("list joins items as the locale does", [
      { label: "one", run: (f) => f.list(["a"]), en: "a", de: "a" },
      { label: "two", run: (f) => f.list(["a", "b"]), en: "a and b", de: "a und b" },
      { label: "three", run: (f) => f.list(["a", "b", "c"]), en: "a, b, and c", de: "a, b und c" },
      {
        label: "three as and",
        run: (f) => f.list(["a", "b", "c"], "and"),
        en: "a, b, and c",
        de: "a, b und c",
      },
    ]),
    pinned("list joins facts as the locale writes a unit list", [
      { label: "one", run: (f) => f.list(["a"], "unit"), en: "a", de: "a" },
      { label: "two", run: (f) => f.list(["a", "b"], "unit"), en: "a, b", de: "a, b" },
      {
        label: "three",
        run: (f) => f.list(["a", "b", "c"], "unit"),
        en: "a, b, c",
        de: "a, b und c",
      },
    ]),
  ],
);
