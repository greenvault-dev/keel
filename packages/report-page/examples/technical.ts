import {
  conversationOverview,
  differenceRows,
  rateGroups,
  shareCurve,
  spreadRows,
} from "@keel-kit/figures";
import { type Rate, rateInterval } from "@keel-kit/metrics";
import {
  figureFrame,
  foldOut,
  grid,
  groups,
  notes,
  type ReportOptions,
  section,
  table,
  verdict,
} from "@keel-kit/report-page";
import { type Severity, VERSIONS } from "./calls.ts";
import {
  COMPARISONS,
  FULFILLED,
  heard,
  POINTS,
  type Point,
  replySeconds,
  SERIOUS,
  secondsOpen,
  trial,
} from "./counts.ts";
import {
  count,
  GROUP_LABELS,
  OVERVIEW_LABELS,
  percent,
  points,
  seconds,
  shareOf,
  views,
  withUnit,
} from "./look.ts";

// The full report for people who check the work: every number with its base and range, every comparison with
// its test, what was measured and what was rated, and the limits.

const NAMES = VERSIONS.map((v) => v.name);
const ALL = [...POINTS, FULFILLED, SERIOUS];

const results = (chosen: readonly Point[], label: string) =>
  figureFrame(
    views(label, (frame) =>
      rateGroups(
        chosen.map((p) => ({
          label: p.label,
          note: p.base,
          rates: trial(p).map((c) => c.rate),
        })),
        { ...frame, groups: NAMES, interval: true, labels: GROUP_LABELS },
      ),
    ),
  );

const differences = (version: number) =>
  figureFrame({
    title: `${NAMES[version]} against Today`,
    ...views(`Differences between ${NAMES[version]} and Today`, (frame) =>
      differenceRows(
        ALL.flatMap((p) => {
          const comparison = trial(p)[version]?.comparison;
          return comparison
            ? [{ label: p.label, comparison, better: p === SERIOUS ? "down" : "up" } as const]
            : [];
        }),
        {
          ...frame,
          scale: { low: -0.7, high: 0.7 },
          labels: {
            points: (d) => `${points(d)} points`,
            unclear: "no clear change",
            empty: "no data",
          },
        },
      ),
    ),
  });

const curve = (
  label: string,
  axis: string,
  shows: "open" | "within",
  upTo: number,
  times: readonly (readonly number[])[],
) =>
  figureFrame(
    views(
      label,
      (frame) =>
        shareCurve(
          times.map((all, i) => ({ label: NAMES[i] ?? "", seconds: all })),
          {
            ...frame,
            shows,
            upTo,
            interval: shows === "open",
            labels: { percent, seconds, axis, empty: "no data", interval: "95% range" },
          },
        ),
      "half",
    ),
  );

const replies = VERSIONS.map((v) => replySeconds(v.calls));

const KINDS: readonly (readonly [string, Severity])[] = [
  ["Wrong opening hours", "serious"],
  ["Promises what the library does not offer", "serious"],
  ["No person offered when asked", "serious"],
  ["Title not repeated before renewing", "medium"],
];
const found = (kind: string, version: number): { all: number; confirmed: number } => {
  const faults = (VERSIONS[version]?.calls ?? []).flatMap(
    (c) => c.reading?.faults.filter((f) => f.kind === kind) ?? [],
  );
  return { all: faults.length, confirmed: faults.filter((f) => f.confirmed).length };
};

const range = (rate: Rate): string => {
  const r = rateInterval(rate);
  return r ? `${Math.round(r.low * 100)}–${Math.round(r.high * 100)}%` : "";
};
const chance = (p: number | undefined): string =>
  p === undefined ? "" : p < 0.001 ? "< 0.001" : p > 0.999 ? "1" : p.toFixed(3);

const clear = ALL.flatMap((p) => trial(p)).filter((c) => c.comparison?.distinguishable).length;
const silent = VERSIONS.map((v) => `${v.calls.length - heard(v.calls).length} (${v.name})`);

export const technical: ReportOptions = {
  title: "Library line: trial of two new versions",
  subtitle: "Full report with statistics and method",
  facts: [
    { key: "Period", value: "1 to 28 March" },
    { key: "Calls", value: `${VERSIONS.reduce((n, v) => n + v.calls.length, 0)}` },
    { key: "Source", value: "invented example" },
  ],
  contentsTitle: "Contents",
  appendixTitle: "Appendix",
  lead: [
    verdict(
      `${clear} of ${COMPARISONS} comparisons with today’s version are clear, all of them improvements: talking during a search and closing the line in both new versions, the opening hours in New alone.`,
    ),
    groups({
      items: VERSIONS.map((v) => ({
        name: v.name,
        text: `${v.calls.length} calls, the caller spoke in ${heard(v.calls).length}.`,
      })),
    }),
  ],
  children: [
    section({
      id: "measured",
      title: "What was measured",
      description: "From the times of the call, without any judgement. Thin lines: 95% range.",
      children: results(
        POINTS.filter((p) => p.how === "measured"),
        "Measured points per version",
      ),
    }),
    section({
      id: "rated",
      title: "What was rated",
      description: "By reading every call with fixed rules. Thin lines: 95% range.",
      children: results(
        [...POINTS.filter((p) => p.how === "rated"), FULFILLED, SERIOUS],
        "Rated points per version",
      ),
    }),
    section({
      id: "changes",
      title: "Differences from today’s version",
      description:
        "With their 95% ranges. A ring means that these calls do not settle it, not that nothing changed.",
      children: [differences(1), differences(2)],
    }),
    section({
      id: "times",
      title: "Times",
      children: [
        figureFrame({
          title: "Time until the assistant replies",
          ...views("Reply times per version", (frame) =>
            spreadRows(
              replies.map((all, i) => ({
                label: NAMES[i] ?? "",
                note: `${all.length} replies`,
                seconds: all,
              })),
              {
                ...frame,
                upTo: 12,
                labels: {
                  summary: (s) => `${withUnit(s.median)}, 9 in 10 within ${withUnit(s.p90)}`,
                  seconds,
                  axis: "time until the reply",
                  cases: "replies",
                  median: "half are faster",
                  middle: "middle half",
                  most: "9 in 10",
                  later: (n) => `${n} later`,
                  empty: "no data",
                },
              },
            ),
          ),
          caption: "The second hill of Today is its silent searches.",
        }),
        grid({
          columns: 2,
          children: [
            section({
              level: 3,
              title: "Lines still open after the goodbye",
              children: curve(
                "Lines still open after the goodbye",
                "time since the goodbye",
                "open",
                60,
                VERSIONS.map((v) => secondsOpen(v.calls)),
              ),
            }),
            section({
              level: 3,
              title: "Replies given within a time",
              children: curve(
                "Replies given within a time",
                "time since the caller stopped",
                "within",
                10,
                replies,
              ),
            }),
          ],
        }),
      ],
    }),
    section({
      id: "calls",
      title: "Calls at a glance",
      description: "One line is one call, every other one shown, by length.",
      children: figureFrame(
        views("Every other call, one row each", (frame) =>
          conversationOverview(
            // All of them would be taller than a page, and paper would shrink them until nobody can read them.
            VERSIONS.map((v) => {
              const calls = heard(v.calls).filter((_, i) => i % 2 === 0);
              return {
                label: v.name,
                note: `${calls.length} calls`,
                conversations: calls.map((c) => c.conversation),
              };
            }),
            { ...frame, lead: "assistant", mark: "goodbye", labels: OVERVIEW_LABELS },
          ),
        ),
      ),
    }),
    section({
      id: "faults",
      title: "Faults found by reading",
      description: "In brackets: how many a second, separate check confirmed.",
      children: table({
        label: "Calls with each fault, per version",
        labelHidden: true,
        columns: [
          { id: "kind", label: "Fault" },
          ...NAMES.map((name) => ({ id: name, label: name, align: "end" as const })),
        ],
        rows: KINDS.map(([kind, severity]) => ({
          id: kind,
          group: severity === "serious" ? "Serious" : "Medium",
          cells: {
            kind,
            ...Object.fromEntries(
              NAMES.map((name, v) => {
                const { all, confirmed } = found(kind, v);
                return [name, `${all} (${confirmed})`];
              }),
            ),
          },
        })),
      }),
    }),
    foldOut({
      title: "Statistics for each point",
      print: "appendix",
      children: [
        table({
          label: "Counts, ranges, differences and tests",
          columns: [
            { id: "version", label: "Version" },
            { id: "count", label: "Count", align: "end" },
            { id: "share", label: "Share", align: "end" },
            { id: "range", label: "95% range", align: "end" },
            { id: "difference", label: "Against Today", align: "end" },
            { id: "low", label: "95% range", align: "end" },
            { id: "p", label: "Corrected p", align: "end" },
          ],
          rows: ALL.flatMap((p) =>
            trial(p).map(({ rate, comparison }, v) => {
              const d = comparison?.difference;
              return {
                id: `${p.label}-${v}`,
                group: p.label,
                cells: {
                  version: NAMES[v] ?? "",
                  count: count(rate),
                  share: shareOf(rate),
                  range: range(rate),
                  difference: d ? points(d.by) : "",
                  low: d ? `${points(d.low)} to ${points(d.high)}` : "",
                  p: chance(comparison?.p),
                },
              };
            }),
          ),
        }),
        `Fisher’s exact test at 5%, corrected after Holm for all ${COMPARISONS} comparisons. Shares have Wilson ranges, differences Newcombe ranges.`,
      ],
    }),
    notes({
      title: "Method",
      items: [
        "The versions ran side by side for four weeks. Each call went to one of them at random.",
        `Left out because the caller never spoke: ${silent.join(", ")}.`,
        "A search counts as silent when nobody speaks for 5 seconds. A line counts as closed when it ends within 10 seconds of the goodbye.",
        "An AI read every call by written rules and their exceptions. A second check read the calls with a fault again, without seeing the first answer.",
      ],
    }),
    notes({
      title: "Limits",
      items: [
        "Few callers asked for a person, so that point says little in either direction.",
        "Speech times come from a log and can be off by some tenths of a second.",
        "Replies within one call resemble each other. Their times are shown but not tested.",
      ],
    }),
  ],
};
