// The notifier: one payload to every device of an owner, skipped while the owner has a visible tab.

import { type Clock, systemClock, withTimeout } from "@keel-kit/base";
import { type Logger, noopLogger } from "@keel-kit/log";
import { InvariantError, isInvariantError } from "@keel-kit/result/invariant";
import type { PushPayload } from "./payload.ts";
import type { Presence } from "./presence.ts";
import {
  isRetryable,
  type PushTransport,
  type SendFailure,
  SendFailures,
  type SendOptions,
  type SendResult,
  type SubscriptionStore,
} from "./send.ts";
import { endpointHost } from "./subscription.ts";

export interface NotifyOptions extends SendOptions {
  /** Send even while the owner has a visible tab. */
  evenIfVisible?: boolean;
}

/**
 * Device counts of one send. `devices` is how many subscriptions the owner had; `delivered`, `gone` and
 * `failed` split them. `failed` counts every failed device and `retryable` those of them whose failure may
 * pass on a later try (timeout, socket failure, 408, 429, 5xx); the rest were refused for good (another
 * status, a refused certificate). Nobody received the push when `delivered` is 0: with `failed` 0 too, the
 * owner had no device left to take it.
 */
export interface NotifyOutcome {
  devices: number;
  delivered: number;
  gone: number;
  failed: number;
  retryable: number;
  /** The owner had a visible tab; nothing was sent. */
  skipped: boolean;
  /**
   * The owner's subscriptions could not be listed: the store failed or did not answer within
   * storeTimeoutMs (logged as push.store_failed). Nothing was sent; a later try may pass.
   */
  storeFailed: boolean;
  /** The longest Retry-After among the retryable failures, in ms, when a push service sent one. */
  retryAfterMs?: number;
}

export interface Notifier {
  send(owner: string, p: PushPayload, o?: NotifyOptions): Promise<NotifyOutcome>;
}

/** How long a send waits for Presence before it sends anyway. */
export const DEFAULT_PRESENCE_TIMEOUT_MS = 2_000;
/** How long a send waits for each SubscriptionStore call. */
export const DEFAULT_STORE_TIMEOUT_MS = 5_000;

export interface NotifierOptions {
  transport: PushTransport;
  store: SubscriptionStore;
  presence?: Presence;
  /**
   * How long a send waits for presence.visible before it sends anyway (fails open, logged as
   * push.presence_failed with reason timeout). Default DEFAULT_PRESENCE_TIMEOUT_MS.
   */
  presenceTimeoutMs?: number;
  /**
   * How long a send waits for each store call. A list that fails or does not answer in time ends the send
   * with storeFailed (nothing sent); a noteResult or remove that does is logged (push.note_failed,
   * push.remove_failed) and the send goes on. Default DEFAULT_STORE_TIMEOUT_MS.
   */
  storeTimeoutMs?: number;
  /** Stamps noteResult and runs the presence and store deadlines. Default the system clock, unref'd. */
  clock?: Clock;
  logger?: Logger;
}

/**
 * Sends to every device of the owner in parallel. Every outcome is noted, a gone one before the
 * subscription is removed. A Presence that fails, or does not answer within presenceTimeoutMs, fails open:
 * the push is sent. Every store call is bounded by storeTimeoutMs, so a stalled store never holds a send.
 * send never rejects for a failing seam; only a bug (InvariantError) throws. Logs carry the owner, the
 * device and the push service's host, never an endpoint path or a payload.
 */
export function createNotifier(o: NotifierOptions): Notifier {
  const { transport, store, presence } = o;
  const clock = o.clock ?? systemClock({ unref: true });
  const logger = o.logger ?? noopLogger;
  const presenceTimeoutMs = o.presenceTimeoutMs ?? DEFAULT_PRESENCE_TIMEOUT_MS;
  if (!Number.isFinite(presenceTimeoutMs) || presenceTimeoutMs <= 0)
    throw new InvariantError("createNotifier: presenceTimeoutMs must be positive and finite");
  const storeTimeoutMs = o.storeTimeoutMs ?? DEFAULT_STORE_TIMEOUT_MS;
  if (!Number.isFinite(storeTimeoutMs) || storeTimeoutMs <= 0)
    throw new InvariantError("createNotifier: storeTimeoutMs must be positive and finite");
  const bounded = <T>(fn: () => Promise<T>) => bound(fn, storeTimeoutMs, clock);
  return {
    async send(owner, p, so) {
      if (presence !== undefined && so?.evenIfVisible !== true) {
        try {
          // Called inside the try: a Presence that throws instead of rejecting fails open too.
          const looked = await withTimeout(presence.visible(owner), presenceTimeoutMs, { clock });
          if (!looked.ok)
            logger.warn("push.presence_failed", {
              owner,
              reason: "timeout",
              ms: presenceTimeoutMs,
            });
          else if (looked.value) {
            logger.debug("push.skipped_visible", { owner, kind: p.kind });
            return { ...empty(), skipped: true };
          }
        } catch (e) {
          if (isInvariantError(e)) throw e;
          logger.warn("push.presence_failed", { owner, reason: "error", err: e });
        }
      }
      const options = sendOptions(so);
      const listed = await bounded(() => store.list(owner));
      if (!listed.ok) {
        logger.error("push.store_failed", { owner, op: "list", ...listed.reason });
        return { ...empty(), storeFailed: true };
      }
      const devices = listed.value;
      const results = await Promise.all(
        devices.map(async ({ deviceId, subscription }) => {
          const host = endpointHost(subscription.endpoint);
          const r = await sendOne(transport, subscription, p, options);
          if (!r.ok)
            logger.warn("push.send_failed", { owner, deviceId, host, ...failureFields(r.error) });
          // Noted first: a store ignores a device it no longer holds.
          const noted = await bounded(() => store.noteResult(owner, deviceId, r, clock.now()));
          if (!noted.ok) logger.error("push.note_failed", { owner, deviceId, ...noted.reason });
          if (r.ok && r.value === "gone") {
            logger.info("push.gone", { owner, deviceId, host });
            const removed = await bounded(() => store.remove(owner, deviceId));
            if (!removed.ok)
              logger.error("push.remove_failed", { owner, deviceId, ...removed.reason });
          }
          return r;
        }),
      );
      const outcome: NotifyOutcome = { ...empty(), devices: devices.length };
      for (const r of results) {
        if (!r.ok) {
          outcome.failed += 1;
          if (isRetryable(r.error)) {
            outcome.retryable += 1;
            const wait = r.error.kind === "rejected" ? r.error.retryAfterMs : undefined;
            if (wait !== undefined)
              outcome.retryAfterMs = Math.max(outcome.retryAfterMs ?? 0, wait);
          }
        } else if (r.value === "gone") outcome.gone += 1;
        else outcome.delivered += 1;
      }
      logger.debug("push.sent", { owner, kind: p.kind, ...outcome });
      return outcome;
    },
  };
}

/** The outcome of a send that reached no device. */
function empty(): NotifyOutcome {
  return {
    devices: 0,
    delivered: 0,
    gone: 0,
    failed: 0,
    retryable: 0,
    skipped: false,
    storeFailed: false,
  };
}

function sendOptions(o: NotifyOptions | undefined): SendOptions | undefined {
  if (o === undefined) return undefined;
  const out: SendOptions = {};
  if (o.ttlS !== undefined) out.ttlS = o.ttlS;
  if (o.urgency !== undefined) out.urgency = o.urgency;
  if (o.topic !== undefined) out.topic = o.topic;
  return out;
}

/** A transport that throws broke its contract; the throw counts as a network failure, a bug rethrows. */
async function sendOne(
  transport: PushTransport,
  to: Parameters<PushTransport["send"]>[0],
  p: PushPayload,
  o: SendOptions | undefined,
): Promise<SendResult> {
  try {
    return await transport.send(to, p, o);
  } catch (e) {
    if (isInvariantError(e)) throw e;
    return { ok: false, error: SendFailures.make("network", "the transport threw", {}, e) };
  }
}

/** What push.send_failed logs of a failure: its kind, and the status, Retry-After or error code it carries. */
function failureFields(e: SendFailure): Record<string, unknown> {
  switch (e.kind) {
    case "rejected":
      return { kind: e.kind, status: e.status, retryAfterMs: e.retryAfterMs };
    case "network":
    case "certificate":
      return { kind: e.kind, code: e.code };
    default:
      return { kind: e.kind };
  }
}

type Bounded<T> =
  | { ok: true; value: T }
  | { ok: false; reason: { reason: "timeout"; ms: number } | { reason: "error"; err: unknown } };

/** Runs one store call under the deadline; a throw or rejection is a failure, a bug rethrows. */
async function bound<T>(fn: () => Promise<T>, ms: number, clock: Clock): Promise<Bounded<T>> {
  try {
    // Called inside the try: a store that throws instead of rejecting is a failure too.
    const r = await withTimeout(fn(), ms, { clock });
    return r.ok ? { ok: true, value: r.value } : { ok: false, reason: { reason: "timeout", ms } };
  } catch (e) {
    if (isInvariantError(e)) throw e;
    return { ok: false, reason: { reason: "error", err: e } };
  }
}
