// What is measured on conversations. A measure that a conversation cannot answer gives the reason, never
// a zero: a missing utterance looks exactly like a silence.
import type { FailureBase, Result } from "@keel-kit/result";
import { invariant } from "@keel-kit/result/invariant";
import type { Conversation, Span, StepOutcome } from "./conversation.ts";
import type { Rate } from "./rates.ts";

/**
 * Why a conversation cannot answer a measure: it has no speech times; some speech may be missing; the
 * times come from a transcript, which is too coarse; its length, steps or marks are not known; or a mark
 * it needs has no time.
 */
export const UNMEASURED = [
  "no_speech",
  "incomplete_speech",
  "transcript_times",
  "no_length",
  "no_steps",
  "no_marks",
  "mark_without_time",
] as const;
export type UnmeasuredKind = (typeof UNMEASURED)[number];
export type Unmeasured = FailureBase<UnmeasuredKind>;
export type Measured<T> = Result<T, Unmeasured>;

const MESSAGES: Readonly<Record<UnmeasuredKind, string>> = {
  no_speech: "the conversation has no speech times",
  incomplete_speech: "some speech may be missing",
  transcript_times: "times from a transcript are too coarse",
  no_length: "the length of the conversation is not known",
  no_steps: "the steps are not known",
  no_marks: "the marks are not known",
  mark_without_time: "a mark of this kind has no time",
};
const known = <T>(value: T): { readonly ok: true; readonly value: T } => ({ ok: true, value });
const unknown = (kind: UnmeasuredKind): { readonly ok: false; readonly error: Unmeasured } => ({
  ok: false,
  error: { kind, message: MESSAGES[kind] },
});

interface Turn extends Span {
  readonly speaker: string;
}

/** Every span of a conversation whose speech times can be trusted, in order. */
function turns(c: Conversation): Measured<readonly Turn[]> {
  if (!c.speech) return unknown("no_speech");
  if (c.speech.source === "transcript") return unknown("transcript_times");
  if (!c.speech.complete) return unknown("incomplete_speech");
  return known(
    c.speech.tracks
      .flatMap(({ speaker, spans }) => spans.map(({ from, to }) => ({ speaker, from, to })))
      .toSorted((a, b) => a.from - b.from || a.to - b.to),
  );
}

const endOf = (c: Conversation): number | undefined => c.seconds ?? c.ending?.at;

/** The first time of a mark of one of `kinds`. Infinity when there is none. */
function firstMark(c: Conversation, kinds: readonly string[]): Measured<number> {
  if (kinds.length === 0) return known(Number.POSITIVE_INFINITY);
  if (!c.marks) return unknown("no_marks");
  const found = c.marks.filter((m) => kinds.includes(m.kind));
  let first = Number.POSITIVE_INFINITY;
  for (const { at } of found) {
    if (at === undefined) return unknown("mark_without_time");
    first = Math.min(first, at);
  }
  return known(first);
}

/**
 * The second up to which a gap in the speech is a silence: the first `until` mark, or the end. Not `ok` when
 * gaps of this conversation say nothing, because speech may be missing in them.
 */
export function listened(c: Conversation, until: readonly string[] = []): Measured<number> {
  const spoken = turns(c);
  if (!spoken.ok) return spoken;
  const mark = firstMark(c, until);
  if (!mark.ok) return mark;
  const length = endOf(c);
  if (length === undefined && mark.value === Number.POSITIVE_INFINITY) return unknown("no_length");
  return known(Math.min(mark.value, length ?? Number.POSITIVE_INFINITY));
}

/** A stretch in which nobody spoke. */
export interface Silence extends Span {
  /** Who spoke before it. Absent at the start. */
  readonly after?: string;
  /** Who spoke next. Absent when nobody did. */
  readonly before?: string;
}

export interface SilenceOptions {
  /** Shorter gaps are left out, in seconds. */
  readonly atLeast: number;
  /** Kinds of marks at which listening stops, such as a handover to a person. */
  readonly until?: readonly string[];
}

/**
 * The stretches in which nobody spoke, from the start to the end: also before the first word, after the
 * last one, and when one side never spoke. A silence that reaches an `until` mark ends there; what comes
 * after it is not counted.
 */
export function silences(c: Conversation, o: SilenceOptions): Measured<readonly Silence[]> {
  invariant(o.atLeast > 0, `atLeast must be greater than 0, but got ${o.atLeast}`);
  const spoken = turns(c);
  if (!spoken.ok) return spoken;
  const heard = listened(c, o.until);
  if (!heard.ok) return heard;
  const stop = heard.value;

  const out: Silence[] = [];
  let end = 0;
  let after: string | undefined;
  const add = (upTo: number, before?: string): void => {
    const to = Math.min(upTo, stop);
    if (to - end < o.atLeast) return;
    out.push({
      from: end,
      to,
      ...(after === undefined ? {} : { after }),
      ...(before === undefined ? {} : { before }),
    });
  };
  for (const turn of spoken.value) {
    // A turn that starts after the stop did not end this silence; the stop did.
    if (turn.from >= stop) break;
    add(turn.from, turn.speaker);
    if (turn.to > end) {
      end = turn.to;
      after = turn.speaker;
    }
  }
  add(stop);
  return known(out);
}

/** The time between the end of one speaker's turn and the reply. */
export interface Wait extends Span {
  readonly seconds: number;
  /** Whether a step ran in the meantime. Absent when the steps or one of their times are not known. */
  readonly withStep?: boolean;
}

export interface Waits {
  readonly waits: readonly Wait[];
  /** The last turn when nobody replied to it. `to` is the end, when it is known. */
  readonly unanswered?: { readonly from: number; readonly to?: number };
}

export interface WaitOptions {
  /** The speaker whose turn ends. */
  readonly after: string;
  /** The speaker who replies. */
  readonly by: string;
  /** Kinds of marks at which listening stops, such as a handover to a person. */
  readonly until?: readonly string[];
}

/**
 * Whether a step ran between `from` and `to`. One without a length that began shortly before, since the
 * last turn of the one who replies, may still have been running: that is not known.
 */
function stepBetween(
  c: Conversation,
  from: number,
  to: number,
  since: number,
): boolean | undefined {
  let unsure = c.steps === undefined;
  for (const { at, seconds } of c.steps ?? []) {
    if (at === undefined) unsure = true;
    else if (at <= to && at + (seconds ?? 0) >= from) return true;
    else if (seconds === undefined && at >= since && at < from) unsure = true;
  }
  return unsure ? undefined : false;
}

/**
 * How long `by` took to reply each time `after` had finished. Several turns of `after` in a row are one.
 * There is no wait when the reply began before the other had finished, when the other only spoke into a
 * turn that went on, or when a third speaker came in between.
 */
export function waits(c: Conversation, o: WaitOptions): Measured<Waits> {
  invariant(o.after !== o.by, "waits needs two different speakers");
  const spoken = turns(c);
  if (!spoken.ok) return spoken;
  const until = firstMark(c, o.until ?? []);
  if (!until.ok) return until;

  const out: Wait[] = [];
  let open: number | undefined;
  // Until when anyone else was heard, and when the replying speaker last began.
  let others = 0;
  let since = 0;
  for (const { speaker, from, to } of spoken.value) {
    if (from >= until.value) break;
    if (speaker === o.after) {
      if (to > others) open = Math.max(open ?? 0, to);
      continue;
    }
    if (open !== undefined && from >= open) {
      if (speaker === o.by) {
        const withStep = stepBetween(c, open, from, since);
        out.push({
          from: open,
          to: from,
          seconds: from - open,
          ...(withStep === undefined ? {} : { withStep }),
        });
      }
      open = undefined;
    } else if (open !== undefined && to > open) open = undefined; // talked over and kept the word
    others = Math.max(others, to);
    if (speaker === o.by) since = from;
  }
  const length = Math.min(until.value, endOf(c) ?? Number.POSITIVE_INFINITY);
  if (open === undefined || open >= length) return known({ waits: out });
  const unanswered =
    length === Number.POSITIVE_INFINITY ? { from: open } : { from: open, to: length };
  return known({ waits: out, unanswered });
}

/**
 * The seconds from the first mark of this kind to the end, such as how long a conversation stays open after
 * the goodbye. The value is undefined when there is no such mark.
 */
export function openAfter(c: Conversation, kind: string): Measured<number | undefined> {
  const mark = firstMark(c, [kind]);
  if (!mark.ok) return mark;
  if (mark.value === Number.POSITIVE_INFINITY) return known(undefined);
  const length = endOf(c);
  return length === undefined ? unknown("no_length") : known(Math.max(0, length - mark.value));
}

/** How many steps ended in each way, for all steps or those of one name. */
export function stepOutcomes(
  c: Conversation,
  name?: string,
): Measured<Readonly<Record<StepOutcome, number>>> {
  if (!c.steps) return unknown("no_steps");
  const out: Record<StepOutcome, number> = { ok: 0, refused: 0, failed: 0, unknown: 0 };
  for (const step of c.steps) if (name === undefined || step.name === name) out[step.outcome]++;
  return known(out);
}

/** Whether this speaker said anything. Needs complete speech only for a "no"; any source will do. */
export function spoke(c: Conversation, speaker: string): Measured<boolean> {
  if (!c.speech) return unknown("no_speech");
  if (c.speech.tracks.some((t) => t.speaker === speaker && t.spans.length > 0)) return known(true);
  return c.speech.complete ? known(false) : unknown("incomplete_speech");
}

/** Whether a conversation is long enough to judge: this speaker spoke and it lasted `atLeast` seconds. */
export function reviewable(
  c: Conversation,
  o: { readonly speaker: string; readonly atLeast: number },
): Measured<boolean> {
  const length = endOf(c);
  if (length !== undefined && length < o.atLeast) return known(false);
  const heard = spoke(c, o.speaker);
  if (!heard.ok || !heard.value) return heard;
  return length === undefined ? unknown("no_length") : known(true);
}

/** How many conversations could not be measured, by reason. Reasons that did not occur are absent. */
export type LeftOut = Readonly<Partial<Record<UnmeasuredKind, number>>>;

export interface Collected<T> {
  readonly values: readonly { readonly id: string; readonly value: T }[];
  readonly leftOut: LeftOut;
}

/** One measure over many conversations, with what was left out and why. */
export function collect<T>(
  conversations: Iterable<Conversation>,
  measure: (c: Conversation) => Measured<T>,
): Collected<T> {
  const values: { id: string; value: T }[] = [];
  const leftOut: Partial<Record<UnmeasuredKind, number>> = {};
  for (const c of conversations) {
    const m = measure(c);
    if (m.ok) values.push({ id: c.id, value: m.value });
    else leftOut[m.error.kind] = (leftOut[m.error.kind] ?? 0) + 1;
  }
  return { values, leftOut };
}

export interface ConversationRate {
  readonly rate: Rate;
  /** Conversations of which the base or the test could not be told. They are not part of `n`. */
  readonly leftOut: LeftOut;
}

/**
 * In how many conversations something is true, with a named base. `among` decides who belongs to the base,
 * such as `(c) => spoke(c, "caller")`; without it every conversation does.
 */
export function rateOf(
  conversations: Iterable<Conversation>,
  o: {
    readonly base: string;
    readonly among?: (c: Conversation) => Measured<boolean>;
    readonly test: (c: Conversation) => Measured<boolean>;
  },
): ConversationRate {
  const { values, leftOut } = collect(conversations, (c): Measured<boolean | undefined> => {
    const member = o.among?.(c) ?? known(true);
    if (!member.ok) return member;
    return member.value ? o.test(c) : known(undefined);
  });
  const n = values.filter(({ value }) => value !== undefined).length;
  const k = values.filter(({ value }) => value === true).length;
  return { rate: { k, n, base: o.base }, leftOut };
}
