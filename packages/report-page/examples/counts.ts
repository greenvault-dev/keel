import { type Rate, type RateCell, rateTable } from "@keel-kit/metrics";
import {
  type Conversation,
  collect,
  openAfter,
  rateOf,
  silences,
  waits,
} from "@keel-kit/metrics/conversation";
import { type Call, type RatedPoint, type Severity, VERSIONS } from "./calls.ts";

// What the reports count, each with its base. All four use the same definitions.

const conversations = (calls: readonly Call[]): readonly Conversation[] =>
  calls.map((c) => c.conversation);

/** Calls in which the caller spoke. The others have nothing to judge, and the reports say how many. */
export const heard = (calls: readonly Call[]): readonly Call[] =>
  calls.filter((c) => c.reading !== undefined);

const rated =
  (point: RatedPoint, base: string) =>
  (calls: readonly Call[]): Rate => {
    const asked = calls.flatMap((c) => c.reading?.points[point] ?? []);
    return { k: asked.filter(Boolean).length, n: asked.length, base };
  };

const hasGoodbye = (c: Conversation): boolean =>
  c.marks?.some((m) => m.kind === "goodbye") ?? false;

export interface Point {
  readonly label: string;
  readonly base: string;
  /** Measured from the times of the call, or rated by reading it. */
  readonly how: "measured" | "rated";
  readonly of: (calls: readonly Call[]) => Rate;
}

const point = (
  label: string,
  base: string,
  how: Point["how"],
  count: (base: string) => Point["of"],
): Point => ({ label, base, how, of: count(base) });

export const HOURS: Point = point(
  "States the opening hours correctly",
  "calls about hours",
  "rated",
  (base) => rated("hours", base),
);
export const SEARCH: Point = point(
  "Keeps talking during a search",
  "calls with a search",
  "measured",
  (base) => (calls) =>
    rateOf(
      conversations(calls).filter((c) => (c.steps?.length ?? 0) > 0),
      {
        base,
        test: (c) => {
          const found = silences(c, { atLeast: 5, until: ["goodbye"] });
          return found.ok ? { ok: true, value: found.value.length === 0 } : found;
        },
      },
    ).rate,
);
export const GOODBYE: Point = point(
  "Closes the line after the goodbye",
  "calls with a goodbye",
  "measured",
  (base) => (calls) =>
    rateOf(conversations(calls).filter(hasGoodbye), {
      base,
      test: (c) => {
        const open = openAfter(c, "goodbye");
        return open.ok ? { ok: true, value: (open.value ?? Infinity) <= 10 } : open;
      },
    }).rate,
);
export const RENEWAL: Point = point(
  "Repeats the title before renewing",
  "calls with a renewal",
  "rated",
  (base) => rated("renewal", base),
);
export const PERSON: Point = point(
  "Offers a person when asked",
  "calls asking for one",
  "rated",
  (base) => rated("person", base),
);

/** What the library and the makers of the line agreed on. */
export const POINTS: readonly Point[] = [HOURS, SEARCH, GOODBYE, RENEWAL, PERSON];

const read =
  (base: string, test: (r: NonNullable<Call["reading"]>) => boolean) =>
  (calls: readonly Call[]): Rate => {
    const all = heard(calls);
    return { k: all.filter((c) => c.reading && test(c.reading)).length, n: all.length, base };
  };

export const fulfilled: (calls: readonly Call[]) => Rate = read(
  "calls",
  (r) => r.fulfilled === "yes",
);
export const withFault = (severity: Severity): ((calls: readonly Call[]) => Rate) =>
  read("calls", (r) => r.faults.some((f) => f.severity === severity));

export const replySeconds = (calls: readonly Call[]): readonly number[] =>
  collect(conversations(calls), (c) =>
    waits(c, { after: "caller", by: "assistant", until: ["goodbye"] }),
  ).values.flatMap(({ value }) => value.waits.map((w) => w.seconds));

export const secondsOpen = (calls: readonly Call[]): readonly number[] =>
  collect(conversations(calls), (c) => openAfter(c, "goodbye")).values.flatMap(
    ({ value }) => value ?? [],
  );

export const FULFILLED: Point = {
  label: "Request fulfilled",
  base: "calls",
  how: "rated",
  of: fulfilled,
};
export const SERIOUS: Point = {
  label: "Call with a serious fault",
  base: "calls",
  how: "rated",
  of: withFault("serious"),
};

const compared = [...POINTS, FULFILLED, SERIOUS];
const table = rateTable(
  compared.map((p) => VERSIONS.map((v) => p.of(v.calls))),
  0,
);

/**
 * A point for every version, each compared with the first. All are counted in one table for all reports about
 * the trial: with a table of its own, a short report could call a change clear that a longer one does not.
 */
export function trial(p: Point): readonly RateCell[] {
  const cells = table[compared.indexOf(p)];
  if (!cells) throw new Error(`${p.label} is not part of the trial's table`);
  return cells;
}
export const COMPARISONS: number = compared.length * (VERSIONS.length - 1);
