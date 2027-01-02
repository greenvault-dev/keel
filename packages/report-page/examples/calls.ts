import type { Conversation, Mark, Span, Step } from "@keel-kit/metrics/conversation";

// Calls to a library line. The library, the calls, the words and the numbers are all invented.

export type Severity = "serious" | "medium";

export interface Fault {
  readonly kind: string;
  readonly severity: Severity;
  /** Whether a second, separate check of the same call agreed. */
  readonly confirmed: boolean;
}

/** What a reader of the call decided by written rules. It cannot be measured from the times. */
export interface Reading {
  readonly fulfilled: "yes" | "partly" | "no";
  /** Only the points that came up in the call. */
  readonly points: Readonly<Partial<Record<RatedPoint, boolean>>>;
  readonly faults: readonly Fault[];
}

export type RatedPoint = "hours" | "renewal" | "person";

export interface Call {
  readonly conversation: Conversation;
  /** Absent when the caller never spoke: there was nothing to read. */
  readonly reading?: Reading;
}

/** How likely each thing is, from 0 to 1, and the usual reply time in seconds. */
interface Habits {
  readonly reply: number;
  readonly quietSearch: number;
  readonly closesLine: number;
  readonly rightHours: number;
  readonly repeatsTitle: number;
  readonly handsOver: number;
  readonly promisesTooMuch: number;
  readonly fulfilled: number;
}

const TODAY: Habits = {
  reply: 1.7,
  quietSearch: 0.66,
  closesLine: 0.42,
  rightHours: 0.52,
  repeatsTitle: 0.6,
  handsOver: 0.7,
  promisesTooMuch: 0.16,
  fulfilled: 0.56,
};
const NEW: Habits = {
  ...TODAY,
  reply: 1.6,
  quietSearch: 0.26,
  closesLine: 0.8,
  rightHours: 0.78,
  repeatsTitle: 0.68,
  promisesTooMuch: 0.15,
  fulfilled: 0.68,
};
const SHORT: Habits = { ...NEW, reply: 1.4, quietSearch: 0.34, rightHours: 0.7, fulfilled: 0.66 };

/** The same numbers on every run, so that a report and its text stay together. */
function dice(seed: number) {
  let state = seed;
  const next = (): number => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
  return {
    chance: (p: number): boolean => next() < p,
    between: (low: number, high: number): number => low + next() * (high - low),
  };
}
type Dice = ReturnType<typeof dice>;

function invent(d: Dice, id: string, habits: Habits): Call {
  const spans: Record<"caller" | "assistant", Span[]> = { caller: [], assistant: [] };
  const steps: Step[] = [];
  const marks: Mark[] = [];
  let now = 0;
  const say = (who: "caller" | "assistant", pause: number, seconds: number): void => {
    spans[who].push({ from: now + pause, to: now + pause + seconds });
    now += pause + seconds;
  };
  const replyTime = (): number => habits.reply * d.between(0.5, 1.2) * d.between(0.8, 1.7);
  const done = (reading?: Reading): Call => ({
    conversation: {
      id,
      seconds: now,
      speech: {
        source: "log",
        complete: true,
        tracks: [
          { speaker: "assistant", spans: spans.assistant },
          { speaker: "caller", spans: spans.caller },
        ],
      },
      steps,
      marks,
      ending: { kind: "hung up", at: now },
    },
    ...(reading && { reading }),
  });

  say("assistant", 0.4, d.between(3, 5));
  if (d.chance(0.12)) {
    now += d.between(3, 12);
    return done();
  }

  const points: Partial<Record<RatedPoint, boolean>> = {};
  const faults: Fault[] = [];
  const fault = (kind: string, severity: Severity): void => {
    faults.push({ kind, severity, confirmed: d.chance(severity === "serious" ? 0.88 : 0.75) });
  };
  const rate = (point: RatedPoint, p: number, kind: string, severity: Severity): void => {
    const good = d.chance(p);
    points[point] = good;
    if (!good) fault(kind, severity);
  };
  const exchange = (): void => {
    say("caller", d.between(0.3, 1.5), d.between(1.5, 6));
    say("assistant", replyTime(), d.between(2.5, 9));
  };

  exchange();
  if (d.chance(0.5)) {
    exchange();
    rate("hours", habits.rightHours, "Wrong opening hours", "serious");
  }
  if (d.chance(0.6)) {
    say("caller", d.between(0.3, 1.2), d.between(2, 6));
    const seconds = d.between(5, 10);
    steps.push({ name: "look up a title", at: now + 0.3, seconds, outcome: "ok" });
    if (!d.chance(habits.quietSearch)) {
      say("assistant", d.between(0.5, 1.2), d.between(1.5, 3));
      say("assistant", d.between(1, 2.5), d.between(1.5, 3));
      say("assistant", d.between(0.8, 2), d.between(3, 8));
    } else say("assistant", seconds + d.between(0.5, 1.5), d.between(3, 8));
  }
  if (d.chance(0.55)) {
    exchange();
    rate("renewal", habits.repeatsTitle, "Title not repeated before renewing", "medium");
  }
  if (d.chance(0.14)) {
    exchange();
    rate("person", habits.handsOver, "No person offered when asked", "serious");
  }
  if (d.chance(habits.promisesTooMuch))
    fault("Promises what the library does not offer", "serious");

  say("caller", d.between(0.4, 1.5), d.between(0.8, 2));
  marks.push({ kind: "goodbye", at: now + 0.8 });
  say("assistant", 0.8, d.between(1, 2.5));
  if (d.chance(habits.closesLine)) now += d.between(1, 7);
  else {
    const rounds = Math.ceil(d.between(0, 4));
    for (let i = 0; i < rounds; i++) say("assistant", 15, 1.5);
    now += d.between(4, 14);
  }
  const fulfilled = d.chance(habits.fulfilled) ? "yes" : d.chance(0.5) ? "partly" : "no";
  return done({ fulfilled, points, faults });
}

const many = (d: Dice, name: string, count: number, habits: Habits): readonly Call[] =>
  Array.from({ length: count }, (_, i) => invent(d, `${name}-${i + 1}`, habits));

const trial = dice(20);

/** A trial of two new versions beside the one in use, over the same four weeks. */
export const VERSIONS: readonly { readonly name: string; readonly calls: readonly Call[] }[] = [
  { name: "Today", calls: many(trial, "today", 126, TODAY) },
  { name: "New", calls: many(trial, "new", 118, NEW) },
  { name: "Short", calls: many(trial, "short", 121, SHORT) },
];

const line = dice(11);

/** Twenty-four weeks of one version. From week 22 on, its searches go quiet more often. */
export const WEEKS: readonly (readonly Call[])[] = Array.from({ length: 24 }, (_, i) =>
  many(line, `week-${i + 1}`, Math.round(line.between(52, 76)), {
    ...NEW,
    quietSearch: i < 21 ? NEW.quietSearch : 0.55,
  }),
);
