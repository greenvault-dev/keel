// ./conversation: one recorded conversation, reduced to times and kinds. It holds no spoken words, so
// measurements survive when a project deletes personal content. Each project writes its own adapter.

/** Where a time was taken from. Times of different sources are not interchangeable. */
export const TIME_SOURCES = ["recording", "log", "transcript"] as const;
export type TimeSource = (typeof TIME_SOURCES)[number];

/**
 * How a step ended. `refused` is a normal negative answer, such as "nothing available"; `failed` is a
 * fault; `unknown` is a step whose result nobody recorded.
 */
export const STEP_OUTCOMES = ["ok", "refused", "failed", "unknown"] as const;
export type StepOutcome = (typeof STEP_OUTCOMES)[number];

/** A stretch of time in seconds from the start of the conversation; `to` is later than `from`. */
export interface Span {
  readonly from: number;
  readonly to: number;
}

/** When one speaker was heard. Spans may be in any order and may overlap those of other speakers. */
export interface SpeechTrack {
  /** The project's own name for the role, such as `caller`. Not a person's name. */
  readonly speaker: string;
  readonly spans: readonly Span[];
}

export interface Speech {
  readonly source: TimeSource;
  /**
   * False when some speech may be missing, for example a turn of which only the start is known. Such a
   * turn is left out of the spans and never given a guessed end. Gaps are then not silences.
   */
  readonly complete: boolean;
  /** One track per speaker. */
  readonly tracks: readonly SpeechTrack[];
}

/** Something the system did during the conversation, such as a lookup. */
export interface Step {
  readonly name: string;
  /** Seconds from the start. Absent when nobody knows; the step still counts. */
  readonly at?: number;
  /** How long it took. */
  readonly seconds?: number;
  readonly outcome: StepOutcome;
  readonly source?: TimeSource;
}

/** A point worth showing or measuring from, such as a goodbye, a finding or a handover. */
export interface Mark {
  /** The project's own kind. */
  readonly kind: string;
  readonly at?: number;
  readonly source?: TimeSource;
}

/** How the conversation ended. */
export interface Ending {
  /** The project's own kind. */
  readonly kind: string;
  readonly at?: number;
}

/**
 * One recorded conversation. A field that is absent is not known. An empty list means that nothing of
 * the kind happened.
 */
export interface Conversation {
  readonly id: string;
  /** ISO 8601 with a time zone. */
  readonly startedAt?: string;
  /** The whole length. */
  readonly seconds?: number;
  readonly speech?: Speech;
  readonly steps?: readonly Step[];
  readonly marks?: readonly Mark[];
  readonly ending?: Ending;
}

export {
  type Collected,
  type ConversationRate,
  collect,
  type LeftOut,
  listened,
  type Measured,
  openAfter,
  rateOf,
  reviewable,
  type Silence,
  type SilenceOptions,
  silences,
  spoke,
  stepOutcomes,
  UNMEASURED,
  type Unmeasured,
  type UnmeasuredKind,
  type Wait,
  type WaitOptions,
  type Waits,
  waits,
} from "./measures.ts";
export { type SpeakingState, speechFromStates } from "./states.ts";
