// Waits on an explicit condition, never a sleep: the one polling loop every target shares, and the one
// WAIT_TIMEOUT message.
import { type Clock, sleep } from "@keel-kit/base";
import { createRedactor, type Redactor, redactUrl } from "@keel-kit/log/redact";
import { err, ok, type Result } from "@keel-kit/result";
import { invariant } from "@keel-kit/result/invariant";
import { type DriveFailure, DriveFailures, type WaitDetails } from "./failures.ts";
import { formatCondition } from "./grammar.ts";
import type { Condition } from "./model.ts";

/**
 * One look at the condition: whether it holds, and what was seen (a URL, "not found", a count). A probe that
 * meets a state the wait cannot outlast (the owner is needed, the device went away) returns that
 * DriveFailure instead, and the wait ends with it at once.
 */
export interface Probe {
  readonly met: boolean;
  readonly last?: string;
}

/** What a timeout message names besides the condition: the page title, its URL and recent errors. */
export interface WaitContext {
  readonly title?: string;
  readonly url?: string;
  readonly recent?: readonly string[];
}

const TAIL = 10;
const LAST_CHARS = 200;

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s);

/**
 * The WAIT_TIMEOUT failure: the message names the condition, the timeout, the elapsed time, the last
 * value, the title and the redacted URL; `details.wait` carries the same numbers and `details.tail` the
 * last ten recent errors. Everything passes the redactor (the credential shapes when none is given).
 */
export function waitTimeoutFailure(i: {
  readonly condition: Condition;
  readonly timeoutMs: number;
  readonly elapsedMs: number;
  readonly last?: string;
  readonly context?: WaitContext;
  readonly redactor?: Redactor;
}): DriveFailure {
  const r = i.redactor ?? createRedactor();
  const condition = r.text(formatCondition(i.condition));
  // A URL seen while waiting on a url= condition loses its query and userinfo like any other URL.
  const seen = i.last !== undefined && i.condition.kind === "url" ? redactUrl(i.last) : i.last;
  const last = seen === undefined ? undefined : clip(r.text(seen), LAST_CHARS);
  const where: string[] = [];
  if (i.context?.title !== undefined) where.push(`title "${r.text(i.context.title)}"`);
  if (i.context?.url !== undefined) where.push(`at ${r.text(redactUrl(i.context.url))}`);
  const message = [
    `wait for ${condition} timed out after ${i.elapsedMs} ms (timeout ${i.timeoutMs} ms)`,
    `last value: ${last ?? "none"}`,
    ...(where.length > 0 ? [where.join(" ")] : []),
  ].join("; ");
  const wait: WaitDetails =
    last === undefined
      ? { condition, timeoutMs: i.timeoutMs, elapsedMs: i.elapsedMs }
      : { condition, timeoutMs: i.timeoutMs, elapsedMs: i.elapsedMs, last };
  const tail = (i.context?.recent ?? []).slice(-TAIL).map((line) => r.text(line));
  return DriveFailures.make("WAIT_TIMEOUT", message, {
    hint: "the condition never held: compare it with the last value and the recent errors, then fix the step or raise the timeout",
    details: tail.length > 0 ? { wait, tail } : { wait },
  });
}

export interface PollOptions {
  readonly clock: Clock;
  readonly condition: Condition;
  readonly timeoutMs: number;
  /** Time between looks; default 100 ms. */
  readonly pollMs?: number;
  /** Read once, when the wait times out. */
  readonly context?: () => WaitContext | Promise<WaitContext>;
  readonly redactor?: Redactor;
}

/**
 * Looks at the condition at once and then every `pollMs` on the clock until it holds or `timeoutMs`
 * passes. The last look happens at the deadline, so a condition that holds then still counts. A probe
 * that returns a DriveFailure ends the wait with it at once: an owner state is never waited out. A probe
 * that throws is a bug and rejects. Callers check a caller's timeout with `checkTimeout` first.
 */
export async function pollUntil(
  probe: () => Probe | DriveFailure | Promise<Probe | DriveFailure>,
  o: PollOptions,
): Promise<Result<{ elapsedMs: number }, DriveFailure>> {
  const pollMs = o.pollMs ?? 100;
  invariant(
    Number.isFinite(o.timeoutMs) && o.timeoutMs >= 0,
    "timeoutMs must be a finite number >= 0",
  );
  invariant(Number.isFinite(pollMs) && pollMs > 0, "pollMs must be a finite number > 0");
  const start = o.clock.now();
  const deadline = start + o.timeoutMs;
  for (;;) {
    const seen = await probe();
    if (DriveFailures.is(seen)) return err(seen);
    const now = o.clock.now();
    if (seen.met) return ok({ elapsedMs: now - start });
    if (now >= deadline) {
      const context = o.context === undefined ? undefined : await o.context();
      return err(
        waitTimeoutFailure({
          condition: o.condition,
          timeoutMs: o.timeoutMs,
          elapsedMs: now - start,
          ...(seen.last === undefined ? {} : { last: seen.last }),
          ...(context === undefined ? {} : { context }),
          ...(o.redactor === undefined ? {} : { redactor: o.redactor }),
        }),
      );
    }
    await sleep(Math.min(pollMs, deadline - now), { clock: o.clock });
  }
}
