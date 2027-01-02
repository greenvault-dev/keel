import { rateRows, rateTrend } from "@keel-kit/figures";
import { type Comparison, compareRates, type Rate } from "@keel-kit/metrics";
import {
  card,
  figureFrame,
  grid,
  headline,
  notes,
  type ReportOptions,
  section,
  verdict,
} from "@keel-kit/report-page";
import { type Call, WEEKS } from "./calls.ts";
import { FULFILLED, heard, POINTS, type Point, SEARCH, SERIOUS } from "./counts.ts";
import { count, excerpts, percent, points, ROW_LABELS, shareOf, views } from "./look.ts";

// The same one or two pages every month: what is unusual, the numbers against the month before, the weeks
// behind them and the calls worth reading.

const SHOWN = 12;
const month: readonly Call[] = WEEKS.slice(-4).flat();
const earlier: readonly Call[] = WEEKS.slice(-8, -4).flat();

const ALL = [...POINTS, FULFILLED, SERIOUS];
const compared = compareRates(ALL.map((p) => ({ now: p.of(month), before: p.of(earlier) })));
const change = (p: Point): { now: Rate; before: Rate; comparison: Comparison } => {
  const comparison = compared[ALL.indexOf(p)];
  if (!comparison) throw new Error(`${p.label} was not compared`);
  return { now: p.of(month), before: p.of(earlier), comparison };
};

const number = (p: Point, label: string, better: "up" | "down") => {
  const { now, before, comparison } = change(p);
  const by = comparison.difference?.by ?? 0;
  const clear = comparison.distinguishable === true;
  return headline({
    label,
    value: shareOf(now),
    base: `${count(now)} ${p.base}. February: ${shareOf(before)}`,
    delta: clear ? `${points(by)} points` : "no clear change",
    ...(clear && { deltaTone: by > 0 === (better === "up") ? "positive" : "negative" }),
  });
};

const trend = (p: Point, title: string) => {
  const rates = WEEKS.map((calls) => p.of(calls));
  return section({
    title,
    children: figureFrame(
      views(
        title,
        (frame) =>
          rateTrend(
            rates
              .slice(-SHOWN)
              .map((rate, i) => ({ label: `${WEEKS.length - SHOWN + i + 1}`, rate })),
            {
              ...frame,
              history: rates.slice(0, -SHOWN),
              upTo: 1,
              labels: {
                base: (r) => `${count(r)} ${r.base ?? "calls"}`,
                percent,
                value: "share of the week",
                expected: "usual range",
                unusual: "unusual",
                empty: "no data",
              },
            },
          ),
        "half",
      ),
    ),
  });
};

export const recurring: ReportOptions = {
  title: "Library line in March",
  subtitle: "Monthly report",
  facts: [
    { key: "Period", value: "Weeks 21 to 24" },
    { key: "Calls", value: `${month.length}, the caller spoke in ${heard(month).length}` },
    { key: "Source", value: "invented example" },
  ],
  lead: [
    verdict(
      "Searches went quiet more often: callers now wait in silence in every second one. Nothing else changed clearly since February.",
    ),
    grid({
      columns: 3,
      children: [
        number(FULFILLED, "Request fulfilled", "up"),
        number(SERIOUS, "Calls with a serious fault", "down"),
        number(SEARCH, "Talks during a search", "up"),
      ],
    }),
  ],
  children: [
    grid({
      columns: 2,
      children: [
        trend(SEARCH, "Talks during a search, by week"),
        trend(SERIOUS, "Serious faults, by week"),
      ],
    }),
    section({
      title: "March against February",
      description: "Share of calls in which it went as wished.",
      children: figureFrame(
        views("Each point in March and February", (frame) =>
          rateRows(
            POINTS.map((p) => ({ label: p.label, better: "up", ...change(p) })),
            { ...frame, labels: { ...ROW_LABELS, now: "March", before: "February" } },
          ),
        ),
      ),
    }),
    section({
      title: "Two calls worth reading",
      children: [
        excerpts("worth-reading", "Read the excerpt", "omit", [
          {
            name: "Silent search",
            note: "11 seconds",
            zero: 3.4,
            group: 0,
            lines: [
              ["caller", 0, 3.4, "Is the travel guide back yet?"],
              ["caller", 9.8, 10.9, "Hello?", "“Hello?”"],
              ["assistant", 14.6, 18.2, "It is due back on Friday.", "Answers"],
            ],
          },
        ]),
        grid({
          columns: 2,
          children: [
            card({
              title: "Silent search",
              subtitle: "Measured",
              children: "Nobody said that it takes time. The caller thought the line was dead.",
            }),
            card({
              title: "“Yes, we are open until six.”",
              subtitle: "Rated serious, second check agrees",
              children: "It closes at two on Saturdays. The caller would have come in vain.",
            }),
          ],
        }),
      ],
    }),
    notes({
      title: "How we counted",
      items: [
        "The usual range comes from all earlier weeks. By chance, 1 week in 20 lies outside it.",
        "Silences and closed lines are measured. An AI rated the rest by fixed rules with their exceptions.",
      ],
    }),
  ],
};
