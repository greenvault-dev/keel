// The Driver seam and the values its verbs return. Every method is required; `capabilities` is the
// only switch, and a verb outside it returns UNSUPPORTED.
import type { Level } from "@keel-kit/log";
import type { Result } from "@keel-kit/result";
import { z } from "zod";
import type { DriveFailure } from "./failures.ts";
import {
  type Condition,
  type Locator,
  type Point,
  type PointUnit,
  type TargetKind,
  type Verb,
} from "./model.ts";

/** A rectangle in one unit. */
export interface Rect {
  readonly unit: PointUnit;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Whether a tap's landing was confirmed (a native picker, for one, cannot be). */
export const TAP_LANDINGS = ["verified", "unverified"] as const;
export type TapLanding = (typeof TAP_LANDINGS)[number];

/** Where a tap went and whether it was seen to land there. A tap seen to miss is TAP_MISSED instead. */
export interface TapReport {
  /** The point actually touched, in the target's own unit. */
  readonly at: Point;
  readonly landing: TapLanding;
  /** A short description of what was hit, such as `button "Save"`. */
  readonly target?: string;
}

export const ARTIFACT_KINDS = ["screenshot", "recording", "trace", "file"] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

/** A file a verb wrote. The path is always inside the session's scratch directory. */
export interface Artifact {
  readonly kind: ArtifactKind;
  readonly path: string;
  readonly mime: string;
  readonly bytes?: number;
}

/**
 * The verbs whose result is an Artifact, as their signatures below say. Only their results are reported as
 * artifacts; any other verb's value is data, whatever its shape.
 */
export const ARTIFACT_VERBS: readonly Verb[] = ["shot", "trace"];

export const artifactSchema: z.ZodType<Artifact> = z.object({
  kind: z.enum(ARTIFACT_KINDS),
  path: z.string().min(1),
  mime: z.string().min(1),
  bytes: z.number().int().nonnegative().exactOptional(),
});

/** One node of the accessibility tree, the same shape on every target. */
export interface A11yNode {
  readonly role: string;
  readonly name?: string;
  readonly value?: string;
  /** A stable identifier: a DOM id, an accessibility identifier or a resource id. */
  readonly id?: string;
  readonly frame?: Rect;
  /** Platform states such as `focused`, `disabled`, `selected`, `hidden`. */
  readonly states?: readonly string[];
  readonly children?: readonly A11yNode[];
}

/** What measure found at one locator. */
export interface LocatorMeasurement {
  readonly of: "locator";
  readonly at: Locator;
  readonly found: boolean;
  readonly visible?: boolean;
  readonly rect?: Rect;
  readonly text?: string;
  /** Target-specific numbers, such as computed sizes, keyed by name. */
  readonly metrics?: Readonly<Record<string, number>>;
}

/** Whether one expected condition held at the moment of measuring, and what was seen. */
export interface ExpectMeasurement {
  readonly of: "expect";
  readonly condition: Condition;
  readonly met: boolean;
  readonly last?: string;
}

/** measure returns one entry per locator, then one per expectation, in the order given. */
export type Measurement = LocatorMeasurement | ExpectMeasurement;

/**
 * One log line the target produced: console output, page errors, device or logcat lines. `mark` is the
 * line's 1-based sequence number in the session; text is already redacted.
 */
export interface LogEntry {
  readonly mark: number;
  /** Epoch milliseconds. */
  readonly at: number;
  readonly level: Level;
  readonly source: string;
  readonly text: string;
}

/**
 * One request in the session's ledger. `mark` is its 1-based sequence number; the URL is redacted
 * (scheme, host and path only). Times are epoch milliseconds; `endedAt` is missing while in flight.
 */
export interface RequestEntry {
  readonly mark: number;
  readonly method: string;
  readonly url: string;
  readonly resourceType?: string;
  readonly status?: number;
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly bytes?: number;
  /** Why the request failed, such as `net::ERR_ABORTED`. */
  readonly failure?: string;
}

/** The session as the driver sees it now. The URL is redacted. */
export interface SessionState {
  readonly kind: TargetKind;
  readonly closed: boolean;
  readonly url?: string;
  readonly title?: string;
  /** The frontmost app's identifier, on device targets. */
  readonly app?: string;
  readonly pid?: number;
  readonly keyboardUp?: boolean;
  readonly tracing: boolean;
  /** The last mark handed out, 0 before the first; pass it as `sinceMark` to read only what follows. */
  readonly marks: { readonly logs: number; readonly requests: number };
}

/**
 * What a teardown did with each thing the session held. Adopted things (an attached browser, a shared
 * runner, a simulator the user booted) are `kept`, never stopped.
 */
export const TEARDOWN_OUTCOMES = ["stopped", "kept", "already-gone", "failed"] as const;
export type TeardownOutcome = (typeof TEARDOWN_OUTCOMES)[number];

export interface TeardownItem {
  /** What it was, such as `process browser` or `sim <alias>`; never a secret. */
  readonly what: string;
  readonly outcome: TeardownOutcome;
  readonly reason?: string;
}

/**
 * `complete` is false when any item failed: one failure never stops the rest. A `kept` item still counts as
 * complete; notStopped lists what is still there.
 */
export interface TeardownReport {
  readonly items: readonly TeardownItem[];
  readonly complete: boolean;
}

/**
 * The items a teardown left in place: `failed` ones and `kept` ones (adopted, handed over, or not provably
 * ours). Empty means everything the session held is stopped or was already gone.
 */
export function notStopped(report: TeardownReport): readonly TeardownItem[] {
  return report.items.filter((i) => i.outcome === "failed" || i.outcome === "kept");
}

/** Where open goes: a URL, or an app with its arguments and environment. */
export type OpenTarget =
  | { readonly url: string }
  | {
      readonly app: string;
      readonly args?: readonly string[];
      readonly env?: Readonly<Record<string, string>>;
      readonly relaunch?: boolean;
    };

export const TYPE_VIAS = ["set", "keys", "runner"] as const;
/** How text goes in: the native setter, real keyboard keys, or the device runner. */
export type TypeVia = (typeof TYPE_VIAS)[number];

export interface LogsOptions {
  /** Only entries with a mark above this one. */
  readonly sinceMark?: number;
  /** Only entries at this level or above. */
  readonly level?: Level;
}

export interface RequestsOptions {
  /** Only entries with a mark above this one. */
  readonly sinceMark?: number;
}

/**
 * One session on one target. Every method is required; a verb outside `capabilities` returns
 * UNSUPPORTED with a hint and never fakes a result. Results never throw for expected failures.
 */
export interface Driver {
  readonly kind: TargetKind;
  readonly capabilities: ReadonlySet<Verb>;
  open(to: OpenTarget): Promise<Result<{ pid?: number }, DriveFailure>>;
  tap(at: Locator, o?: { readonly holdMs?: number }): Promise<Result<TapReport, DriveFailure>>;
  drag(
    from: Point,
    to: Point,
    o?: { readonly pressMs?: number; readonly ms?: number; readonly holdMs?: number },
  ): Promise<Result<void, DriveFailure>>;
  pinch(c: Point, scale: number, o?: { readonly ms?: number }): Promise<Result<void, DriveFailure>>;
  type(
    text: string,
    o?: { readonly into?: Locator; readonly replace?: boolean; readonly via?: TypeVia },
  ): Promise<Result<{ value?: string }, DriveFailure>>;
  key(name: string): Promise<Result<void, DriveFailure>>;
  scroll(o: { readonly into?: Locator; readonly dy?: number }): Promise<Result<void, DriveFailure>>;
  /** Waits until the condition holds; WAIT_TIMEOUT names it, the timeout, the time spent and the last value. */
  wait(
    c: Condition,
    o?: { readonly timeoutMs?: number },
  ): Promise<Result<{ elapsedMs: number }, DriveFailure>>;
  /**
   * Writes a screenshot inside scratch; a name that would leave scratch is USAGE. No shot overwrites
   * another of the session: a name whose file the session already wrote (an unnamed shot's included,
   * compared without case) is USAGE, and an unnamed shot takes a path no earlier shot has.
   */
  shot(name?: string): Promise<Result<Artifact, DriveFailure>>;
  tree(): Promise<Result<A11yNode, DriveFailure>>;
  measure(
    at: readonly Locator[],
    o?: { readonly expect?: readonly Condition[] },
  ): Promise<Result<Measurement[], DriveFailure>>;
  logs(o?: LogsOptions): Promise<Result<LogEntry[], DriveFailure>>;
  requests(o?: RequestsOptions): Promise<Result<RequestEntry[], DriveFailure>>;
  eval(js: string): Promise<Result<unknown, DriveFailure>>;
  /** start returns undefined; stop returns the trace. */
  trace(op: "start" | "stop"): Promise<Result<Artifact | undefined, DriveFailure>>;
  state(): Promise<SessionState>;
  /** Idempotent: a second close stops nothing and reports complete. */
  close(): Promise<TeardownReport>;
}
