import { conversationOverview, rateGroups, shareCurve } from "@keel-kit/figures";
import {
  figureFrame,
  grid,
  groups,
  headline,
  notes,
  type ReportOptions,
  section,
  tabs,
  toggle,
  verdict,
} from "@keel-kit/report-page";
import { VERSIONS } from "./calls.ts";
import {
  FULFILLED,
  GOODBYE,
  heard,
  POINTS,
  type Point,
  replySeconds,
  SEARCH,
  SERIOUS,
  secondsOpen,
  trial,
} from "./counts.ts";
import {
  count,
  excerpts,
  GROUP_LABELS,
  type Line,
  OVERVIEW_LABELS,
  percent,
  seconds,
  shareOf,
  views,
} from "./look.ts";

// Two to four pages for the people who choose between versions: the same points side by side, the same
// situation in each version, and every call at a glance.

const NAMES = VERSIONS.map((v) => v.name);

const best = (p: Point, label: string, version: number) => {
  const cells = trial(p);
  const [today, chosen] = [cells[0], cells[version]];
  if (!today || !chosen) throw new Error("The trial needs this version");
  return headline({
    label,
    value: shareOf(chosen.rate),
    base: `${NAMES[version]}, ${count(chosen.rate)} ${p.base}. Today: ${shareOf(today.rate)}`,
  });
};

const results = (interval: boolean) =>
  figureFrame(
    views("Share of calls that went as wished, per point and version", (frame) =>
      rateGroups(
        [...POINTS, FULFILLED].map((p) => ({
          label: p.label,
          note: `${p.base}, ${p.how}`,
          rates: trial(p).map((c) => c.rate),
        })),
        { ...frame, groups: NAMES, interval, labels: GROUP_LABELS },
      ),
    ),
  );

const situation = (
  id: string,
  zero: readonly number[],
  lines: readonly (readonly Line[])[],
  p: Point,
  end: readonly number[] = [],
) =>
  excerpts(
    id,
    "Read the three excerpts",
    "omit",
    lines.map((l, i) => {
      const cell = trial(p)[i];
      const last = end[i];
      return {
        name: NAMES[i] ?? "",
        note: cell ? count(cell.rate) : "",
        zero: zero[i] ?? 0,
        lines: l,
        group: i,
        ...(last !== undefined && { end: last }),
      };
    }),
  );

const overview = (aligned: boolean) =>
  figureFrame(
    views("Every third call, one row each", (frame) =>
      conversationOverview(
        VERSIONS.map((v) => {
          const calls = heard(v.calls).filter((_, i) => i % 3 === 0);
          return {
            label: v.name,
            note: `${calls.length} calls`,
            conversations: calls.map((c) => c.conversation),
          };
        }),
        {
          ...frame,
          lead: "assistant",
          mark: "goodbye",
          aligned,
          labels: {
            ...OVERVIEW_LABELS,
            axis: aligned ? "minutes before and after the goodbye" : OVERVIEW_LABELS.axis,
          },
        },
      ),
    ),
  );

const curve = (
  label: string,
  shows: "open" | "within",
  upTo: number,
  times: (v: (typeof VERSIONS)[number]) => readonly number[],
) =>
  figureFrame(
    views(
      label,
      (frame) =>
        shareCurve(
          VERSIONS.map((v) => ({ label: v.name, seconds: times(v) })),
          {
            ...frame,
            shows,
            upTo,
            labels: {
              percent,
              seconds,
              empty: "no data",
              axis: shows === "open" ? "time since the goodbye" : "time since the caller stopped",
            },
          },
        ),
      "half",
    ),
  );

export const comparison: ReportOptions = {
  title: "Library line: three versions compared",
  subtitle: "Trial of two new versions beside today’s",
  facts: [
    { key: "Period", value: "1 to 28 March" },
    { key: "Calls", value: `${VERSIONS.reduce((n, v) => n + v.calls.length, 0)}` },
    { key: "Source", value: "invented example" },
  ],
  lead: [
    verdict(
      "Both new versions talk during a search and close the line far more often than today’s. Only New is also clearly better at the opening hours.",
    ),
    groups({
      items: [
        { name: "Today", text: "The version in use." },
        { name: "New", text: "The same instructions, improved on the five points." },
        { name: "Short", text: "A rewrite with half the instructions." },
      ],
    }),
    grid({
      columns: 3,
      children: [
        best(SEARCH, "Talks during a search", 1),
        best(GOODBYE, "Closes the line", 1),
        best(SERIOUS, "Calls with a serious fault", 1),
      ],
    }),
  ],
  children: [
    grid({
      columns: 2,
      children: [
        section({
          title: "Lines still open",
          description: "After the assistant’s goodbye.",
          children: curve("Lines still open after the goodbye", "open", 60, (v) =>
            secondsOpen(v.calls),
          ),
        }),
        section({
          title: "Replies given",
          description: "Searches are the slow end.",
          children: curve("Replies given within a time", "within", 10, (v) =>
            replySeconds(v.calls),
          ),
        }),
      ],
    }),
    section({
      title: "Results on each point",
      description: "Share of calls in which it went as wished.",
      children: toggle({
        label: "Show 95% ranges",
        checked: true,
        off: results(false),
        on: results(true),
      }),
    }),
    section({
      title: "The same situation in each version",
      description: "One typical excerpt each, on one clock. The numbers are for all calls.",
      children: tabs({
        id: "situation",
        label: "Situation",
        print: "all",
        tabs: [
          {
            label: "Searching",
            children: [
              "The caller asks for a book that has to be looked up. 0:00 is the end of the question.",
              situation(
                "searching",
                [3.2, 3.6, 3.1],
                [
                  [
                    ["caller", 0, 3.2, "Do you have the second volume of the atlas?"],
                    ["assistant", 12.1, 17.4, "Yes, one copy is on the shelf.", "Answers"],
                  ],
                  [
                    ["caller", 0, 3.6, "Do you have the second volume of the atlas?"],
                    ["assistant", 4.8, 7, "Let me look that up.", "Says what it does"],
                    ["assistant", 9.2, 11, "I have found both volumes."],
                    ["assistant", 12.2, 17, "One copy of the second is on the shelf.", "Answers"],
                  ],
                  [
                    ["caller", 0, 3.1, "Is the second volume of the atlas there?"],
                    ["assistant", 4, 5.1, "One moment.", "“One moment”"],
                    ["assistant", 8.6, 12.2, "Yes, on the shelf.", "Answers"],
                  ],
                ],
                SEARCH,
              ),
            ],
          },
          {
            label: "Saying goodbye",
            children: [
              "The caller has nothing more to ask. 0:00 is the assistant’s goodbye.",
              situation(
                "goodbye",
                [2.6, 2.4, 2.2],
                [
                  [
                    ["caller", 0, 1.7, "That was all, thank you."],
                    ["assistant", 2.6, 4.3, "You are welcome. Goodbye.", "Goodbye"],
                    ["assistant", 19.5, 21, "Are you still there?", "Asks again"],
                  ],
                  [
                    ["caller", 0, 1.6, "That was all, thank you."],
                    ["assistant", 2.4, 4.4, "Enjoy the atlas. Goodbye.", "Goodbye"],
                  ],
                  [
                    ["caller", 0, 1.5, "Thanks, that is all."],
                    ["assistant", 2.2, 3.1, "Goodbye.", "Goodbye"],
                  ],
                ],
                GOODBYE,
                [30, 8.5, 6.4],
              ),
            ],
          },
        ],
      }),
    }),
    section({
      title: "Calls at a glance",
      description: "One line is one call, every third one shown, by length.",
      children: toggle({
        label: "Line up at the goodbye",
        off: overview(false),
        on: overview(true),
      }),
    }),
    notes({
      title: "How we counted",
      items: [
        "Calls in which the caller never spoke are left out.",
        "Measured points come from the times of the call. Rated points come from an AI that read every call by fixed rules with their exceptions.",
        "The versions ran side by side and got their calls at random.",
      ],
    }),
  ],
};
