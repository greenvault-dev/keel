// The closed failure set of the interaction contract, its exit codes and the shared constructors.
import { defineFailures, err, type FailureOf, type Failures, type Result } from "@keel-kit/result";
import { z } from "zod";
import {
  EXIT,
  type ExitCode,
  NEEDS_OWNER_REASONS,
  type NeedsOwnerReason,
  type Point,
  type TargetKind,
  UNITS_BY_TARGET,
  type Verb,
} from "./model.ts";

/** What a timed-out wait saw: the condition as written, the timeout, the time spent and the last value. */
export interface WaitDetails {
  condition: string;
  timeoutMs: number;
  elapsedMs: number;
  last?: string;
}

/** Redacted details: who holds a lease and until when, a log tail, and a timed-out wait. */
export interface DriveDetails {
  holder?: string;
  until?: string;
  tail?: string[];
  wait?: WaitDetails;
}

/** Every kind carries this payload: a hint is required, an owner reason marks an owner state. */
export interface DrivePayload {
  hint: string;
  needsOwner?: NeedsOwnerReason;
  details?: DriveDetails;
}

const waitDetails = z.object({
  condition: z.string(),
  timeoutMs: z.number(),
  elapsedMs: z.number(),
  last: z.string().exactOptional(),
});
const details = z.object({
  holder: z.string().exactOptional(),
  until: z.string().exactOptional(),
  tail: z.array(z.string()).exactOptional(),
  wait: waitDetails.exactOptional(),
});
const payload = z.object({
  hint: z.string().min(1),
  needsOwner: z.enum(NEEDS_OWNER_REASONS).exactOptional(),
  details: details.exactOptional(),
});

/** The closed set of error codes. One kind per code; written upper-case, as they appear on the wire. */
export const DriveFailures: Failures<{
  USAGE: DrivePayload;
  TOOL_MISSING: DrivePayload;
  BROWSER_MISSING: DrivePayload;
  CHANNEL_MISSING: DrivePayload;
  LAUNCH_FAILED: DrivePayload;
  ATTACH_FAILED: DrivePayload;
  DISPLAY_UNAVAILABLE: DrivePayload;
  PROFILE_LOCKED: DrivePayload;
  SERVER_NOT_UP: DrivePayload;
  SERVER_EXITED: DrivePayload;
  WAIT_TIMEOUT: DrivePayload;
  TARGET_NOT_FOUND: DrivePayload;
  TARGET_COVERED: DrivePayload;
  TAP_MISSED: DrivePayload;
  TYPE_MISMATCH: DrivePayload;
  KEYBOARD_NOT_UP: DrivePayload;
  DEVICE_NOT_FOUND: DrivePayload;
  DEVICE_UNREACHABLE: DrivePayload;
  TUNNEL_UNAVAILABLE: DrivePayload;
  RUNNER_NOT_READY: DrivePayload;
  RUNNER_SHARED: DrivePayload;
  LEASE_HELD: DrivePayload;
  UNSUPPORTED: DrivePayload;
  NEEDS_OWNER: DrivePayload;
  TEARDOWN_INCOMPLETE: DrivePayload;
}> = defineFailures({
  USAGE: payload,
  TOOL_MISSING: payload,
  BROWSER_MISSING: payload,
  CHANNEL_MISSING: payload,
  LAUNCH_FAILED: payload,
  ATTACH_FAILED: payload,
  DISPLAY_UNAVAILABLE: payload,
  PROFILE_LOCKED: payload,
  SERVER_NOT_UP: payload,
  SERVER_EXITED: payload,
  WAIT_TIMEOUT: payload,
  TARGET_NOT_FOUND: payload,
  TARGET_COVERED: payload,
  TAP_MISSED: payload,
  TYPE_MISMATCH: payload,
  KEYBOARD_NOT_UP: payload,
  DEVICE_NOT_FOUND: payload,
  DEVICE_UNREACHABLE: payload,
  TUNNEL_UNAVAILABLE: payload,
  RUNNER_NOT_READY: payload,
  RUNNER_SHARED: payload,
  LEASE_HELD: payload,
  UNSUPPORTED: payload,
  NEEDS_OWNER: payload,
  TEARDOWN_INCOMPLETE: payload,
});
export type DriveFailure = FailureOf<typeof DriveFailures>;
export type DriveErrorCode = DriveFailure["kind"];
/** A failure as it travels: kind, message and payload, never the cause. */
export type DriveWireFailure = ReturnType<typeof DriveFailures.toWire>;

/** The exit code of each kind. A typo or a missing kind fails the typecheck. */
const EXIT_OF = {
  USAGE: EXIT.usage,
  TOOL_MISSING: EXIT.missing,
  BROWSER_MISSING: EXIT.missing,
  CHANNEL_MISSING: EXIT.missing,
  LAUNCH_FAILED: EXIT.failed,
  ATTACH_FAILED: EXIT.unreachable,
  DISPLAY_UNAVAILABLE: EXIT.missing,
  PROFILE_LOCKED: EXIT.busy,
  SERVER_NOT_UP: EXIT.timeout,
  SERVER_EXITED: EXIT.failed,
  WAIT_TIMEOUT: EXIT.timeout,
  TARGET_NOT_FOUND: EXIT.failed,
  TARGET_COVERED: EXIT.failed,
  TAP_MISSED: EXIT.failed,
  TYPE_MISMATCH: EXIT.failed,
  KEYBOARD_NOT_UP: EXIT.failed,
  DEVICE_NOT_FOUND: EXIT.missing,
  DEVICE_UNREACHABLE: EXIT.unreachable,
  TUNNEL_UNAVAILABLE: EXIT.unreachable,
  RUNNER_NOT_READY: EXIT.unreachable,
  RUNNER_SHARED: EXIT.busy,
  LEASE_HELD: EXIT.busy,
  UNSUPPORTED: EXIT.unsupported,
  NEEDS_OWNER: EXIT.owner,
  TEARDOWN_INCOMPLETE: EXIT.failed,
} as const satisfies Record<DriveErrorCode, ExitCode>;

/** The exit code of a kind. NEEDS_OWNER, the owner kind, exits 10. */
export function exitOf(kind: DriveErrorCode): ExitCode {
  return EXIT_OF[kind];
}

/**
 * The exit code of a failure: 10 whenever it names an owner reason, whatever its kind, so a state that
 * needs the owner always stands apart; otherwise its kind's code.
 */
export function exitOfFailure(f: Pick<DriveFailure, "kind" | "needsOwner">): ExitCode {
  return f.needsOwner === undefined ? exitOf(f.kind) : EXIT.owner;
}

/** NEEDS_OWNER with its reason: reported at once, never waited out. */
export function needsOwnerFailure(
  reason: NeedsOwnerReason,
  message: string,
  hint: string,
  d?: DriveDetails,
): DriveFailure {
  return DriveFailures.make(
    "NEEDS_OWNER",
    message,
    d === undefined ? { hint, needsOwner: reason } : { hint, needsOwner: reason, details: d },
  );
}

/** The UNSUPPORTED answer for a verb outside a target's capabilities. It never fakes a result. */
export function unsupported(
  verb: Verb,
  d: { readonly kind: TargetKind; readonly capabilities: ReadonlySet<Verb> },
): Result<never, DriveFailure> {
  const supported = [...d.capabilities].join(", ");
  return err(
    DriveFailures.make("UNSUPPORTED", `${verb} is not supported on ${d.kind}`, {
      hint:
        supported === "" ? `${d.kind} supports no verbs here` : `${d.kind} supports: ${supported}`,
    }),
  );
}

/** USAGE when a point is in a unit the target does not have; undefined when the unit fits. */
export function checkPoint(kind: TargetKind, p: Point): DriveFailure | undefined {
  const units = UNITS_BY_TARGET[kind];
  if (units.includes(p.unit)) return undefined;
  return DriveFailures.make("USAGE", `${kind} has no ${p.unit} coordinates`, {
    hint: `write the point as ${units.map((u) => `${u}:X,Y`).join(" or ")}`,
  });
}

/** USAGE when a caller's timeout is not a finite number of milliseconds at or above 0; undefined when it is. */
export function checkTimeout(timeoutMs: number): DriveFailure | undefined {
  if (Number.isFinite(timeoutMs) && timeoutMs >= 0) return undefined;
  return DriveFailures.make("USAGE", `timeout ${timeoutMs} is not a number of milliseconds`, {
    hint: "give the timeout as a whole number of milliseconds, 0 or more",
  });
}
