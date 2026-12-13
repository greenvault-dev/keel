// The notifier: one payload to every device of an owner, skipped while the owner has a visible tab.

import { type Clock, systemClock, withTimeout } from "@keel-kit/base";
import { type Logger, noopLogger } from "@keel-kit/log";
import { InvariantError, isInvariantError } from "@keel-kit/result/invariant";
import type { PushPayload } from "./payload.ts";
import type { Presence } from "./presence.ts";
import {
  isRetryable,
  type PushTransport,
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
 * Device counts of one send. `failed` counts every failed device and `retryable` those of them whose
 * failure may pass on a later try (timeout, socket failure, 408, 429, 5xx); the rest were refused for good.
 * `skipped`: the owner had a visible tab, nothing was sent.
 */
export interface NotifyOutcome {
  delivered: number;
  gone: number;
  failed: number;
  retryable: number;
  skipped: boolean;
}

export interface Notifier {
  send(owner: string, p: PushPayload, o?: NotifyOptions): Promise<NotifyOutcome>;
}

/** How long a send waits for Presence before it sends anyway. */
export const DEFAULT_PRESENCE_TIMEOUT_MS = 2_000;

export interface NotifierOptions {
  transport: PushTransport;
  store: SubscriptionStore;
  presence?: Presence;
  /**
   * How long a send waits for presence.visible before it sends anyway (fails open, logged as
   * push.presence_failed with reason timeout). Default DEFAULT_PRESENCE_TIMEOUT_MS.
   */
  presenceTimeoutMs?: number;
  /** Stamps noteResult and runs the presence deadline. Default the system clock, unref'd. */
  clock?: Clock;
  logger?: Logger;
}

/**
 * Sends to every device of the owner in parallel. Every outcome is noted, a gone one before the
 * subscription is removed. A Presence that fails, or does not answer within presenceTimeoutMs, fails open:
 * the push is sent. Logs carry the owner, the device and the push service's host, never an endpoint path or
 * a payload.
 */
export function createNotifier(o: NotifierOptions): Notifier {
  const { transport, store, presence } = o;
  const clock = o.clock ?? systemClock({ unref: true });
  const logger = o.logger ?? noopLogger;
  const presenceTimeoutMs = o.presenceTimeoutMs ?? DEFAULT_PRESENCE_TIMEOUT_MS;
  if (!Number.isFinite(presenceTimeoutMs) || presenceTimeoutMs <= 0)
    throw new InvariantError("createNotifier: presenceTimeoutMs must be positive and finite");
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
            return { delivered: 0, gone: 0, failed: 0, retryable: 0, skipped: true };
          }
        } catch (e) {
          if (isInvariantError(e)) throw e;
          logger.warn("push.presence_failed", { owner, reason: "error", err: e });
        }
      }
      const options = sendOptions(so);
      const devices = await store.list(owner);
      const results = await Promise.all(
        devices.map(async ({ deviceId, subscription }) => {
          const host = endpointHost(subscription.endpoint);
          const r = await sendOne(transport, subscription, p, options);
          if (!r.ok) {
            const status = r.error.kind === "rejected" ? r.error.status : undefined;
            logger.warn("push.send_failed", { owner, deviceId, host, kind: r.error.kind, status });
          }
          // Noted first: a store ignores a device it no longer holds.
          await settle(logger, "push.note_failed", { owner, deviceId }, () =>
            store.noteResult(owner, deviceId, r, clock.now()),
          );
          if (r.ok && r.value === "gone") {
            logger.info("push.gone", { owner, deviceId, host });
            await settle(logger, "push.remove_failed", { owner, deviceId }, () =>
              store.remove(owner, deviceId),
            );
          }
          return r;
        }),
      );
      const outcome: NotifyOutcome = {
        delivered: 0,
        gone: 0,
        failed: 0,
        retryable: 0,
        skipped: false,
      };
      for (const r of results) {
        if (!r.ok) {
          outcome.failed += 1;
          if (isRetryable(r.error)) outcome.retryable += 1;
        } else if (r.value === "gone") outcome.gone += 1;
        else outcome.delivered += 1;
      }
      logger.debug("push.sent", { owner, kind: p.kind, ...outcome });
      return outcome;
    },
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

async function settle(
  logger: Logger,
  event: string,
  fields: Record<string, string>,
  fn: () => Promise<void>,
): Promise<void> {
  try {
    await fn();
  } catch (e) {
    logger.error(event, { ...fields, err: e });
  }
}
