import { rateRows } from "@keel-kit/figures";
import {
  figureFrame,
  grid,
  headline,
  notes,
  type ReportOptions,
  section,
  verdict,
} from "@keel-kit/report-page";
import { VERSIONS } from "./calls.ts";
import { FULFILLED, HOURS, heard, POINTS, type Point, SERIOUS, trial } from "./counts.ts";
import { count, ROW_LABELS, shareOf, views } from "./look.ts";

// One page for someone outside the project: what was decided, three numbers, one figure, how it was counted.
// No tests and no ranges. A change that the calls do not settle is said in words.

const pair = (p: Point) => {
  const [before, now] = trial(p);
  if (!before || !now) throw new Error("The trial needs two versions");
  return { before: before.rate, now: now.rate, comparison: now.comparison };
};
const number = (p: Point, label: string) => {
  const { before, now } = pair(p);
  return headline({
    label,
    value: shareOf(now),
    base: `${count(now)} ${p.base}. Before: ${shareOf(before)}, ${count(before)}`,
  });
};
const tried = VERSIONS[1]?.calls ?? [];
const silent = tried.length - heard(tried).length;

export const summary: ReportOptions = {
  title: "Library line: the new version",
  subtitle: "What changed for callers in the first four weeks",
  facts: [
    { key: "Period", value: "1 to 28 March" },
    { key: "Calls", value: `${tried.length} with the new version` },
    { key: "Source", value: "invented example" },
  ],
  lead: [
    verdict(
      "Callers get the right opening hours more often and wait in silence less. Three calls in ten still have a serious fault.",
    ),
    grid({
      columns: 3,
      children: [
        number(FULFILLED, "Request fulfilled"),
        number(SERIOUS, "With a serious fault"),
        number(HOURS, "Right opening hours"),
      ],
    }),
  ],
  children: [
    section({
      title: "The five points we agreed on",
      description: "Share of calls in which it went as agreed, new version against the one before.",
      children: figureFrame(
        views("Share of calls that went as agreed, per point", (frame) =>
          rateRows(
            POINTS.map((p) => {
              const { comparison, ...rates } = pair(p);
              return { label: p.label, ...rates, better: "up", ...(comparison && { comparison }) };
            }),
            {
              ...frame,
              group: 1,
              interval: false,
              labels: { ...ROW_LABELS, now: "new version", before: "version before" },
            },
          ),
        ),
      ),
    }),
    notes({
      title: "How we counted",
      items: [
        `Silences and closed lines are measured. An AI rated the rest by fixed rules with their exceptions. ${silent} calls without a word from the caller are left out.`,
        "A serious fault misinforms callers or leaves them without help. “No clear change”: these calls do not settle it.",
      ],
    }),
  ],
};
