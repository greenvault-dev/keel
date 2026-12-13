/// <reference types="node" />
// The web-push transport: vets the endpoint again, encrypts and signs through web-push, and classifies
// the answer under a deadline.

import { Agent } from "node:https";
import { type Clock, errorCode, systemClock, withTimeout } from "@keel-kit/base";
import { type Logger, noopLogger } from "@keel-kit/log";
import { InvariantError } from "@keel-kit/result/invariant";
import { sendNotification } from "web-push";
import {
  classifyStatus,
  type PushTransport,
  SendFailures,
  type SendResult,
  vetSend,
} from "./send.ts";
import { checkHostSuffixes, type ParseSubscriptionOptions } from "./subscription.ts";
import type { Vapid } from "./vapid.ts";
import type { WebPushLib } from "./web-push-lib.ts";

export type { WebPushLib } from "./web-push-lib.ts";

/** The deadline of one send. */
export const DEFAULT_SEND_TIMEOUT_MS = 15_000;
/** How long the push service keeps an undelivered message: one day. */
export const DEFAULT_TTL_S = 86_400;

export interface WebPushTransportOptions extends ParseSubscriptionOptions {
  timeoutMs?: number;
  /** Default webPushLib(), web-push itself. */
  lib?: WebPushLib;
  /** The deadline's clock. Default the system clock, unref'd. */
  clock?: Clock;
  logger?: Logger;
}

/**
 * web-push as a WebPushLib. web-push takes no signal, so each send gets an https.Agent of its own, which an
 * abort destroys: a push service that trickles bytes would otherwise keep the request and its growing
 * response buffer alive after the deadline. The cost is one connection per send, none reused.
 */
export function webPushLib(): WebPushLib {
  return {
    sendNotification(subscription, payload, { signal, ...options }) {
      const agent = new Agent({ keepAlive: false });
      const end = (): void => agent.destroy();
      if (signal.aborted) end();
      else signal.addEventListener("abort", end, { once: true });
      const sending: Promise<{ statusCode: number }> = sendNotification(subscription, payload, {
        ...options,
        agent,
      });
      return sending.finally(() => {
        signal.removeEventListener("abort", end);
        end();
      });
    },
  };
}

/**
 * A PushTransport over web-push. Before any send it runs vetSend: the options are checked (a bug throws),
 * the subscription is vetted again with the same options as parseSubscription (a refused one is `gone`, so
 * the notifier removes it, and nothing is sent), and a payload over PUSH_PAYLOAD_MAX_BYTES is `rejected`
 * 413. 2xx is sent, 404 and 410 gone, 408, 429 and 5xx retryable, other statuses permanent; no answer
 * within timeoutMs is `timeout` (the request is then aborted), a socket error `network`. A malformed extra
 * suffix throws here, at construction.
 */
export function webPushTransport(v: Vapid, o?: WebPushTransportOptions): PushTransport {
  const timeoutMs = o?.timeoutMs ?? DEFAULT_SEND_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
    throw new InvariantError("webPushTransport: timeoutMs must be positive and finite");
  const lib = o?.lib ?? webPushLib();
  const clock = o?.clock ?? systemClock({ unref: true });
  const logger = o?.logger ?? noopLogger;
  const vetting: ParseSubscriptionOptions = {};
  if (o?.extraHostSuffixes !== undefined)
    vetting.extraHostSuffixes = checkHostSuffixes(o.extraHostSuffixes);
  if (o?.allowLocal !== undefined) vetting.allowLocal = o.allowLocal;

  return {
    async send(to, p, so) {
      const vetted = vetSend(to, p, so, vetting, logger);
      if (!vetted.ok) return vetted.result;
      const s = vetted.to;
      const abort = new AbortController();
      try {
        // Inside the try: an injected lib that throws instead of rejecting is classified, not thrown.
        const sending = lib.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          JSON.stringify(p),
          {
            vapidDetails: {
              subject: v.subject,
              publicKey: v.publicKey,
              privateKey: v.privateKey.reveal(),
            },
            TTL: so?.ttlS ?? DEFAULT_TTL_S,
            urgency: so?.urgency ?? "normal",
            ...(so?.topic === undefined ? {} : { topic: so.topic }),
            timeout: timeoutMs,
            signal: abort.signal,
          },
        );
        const r = await withTimeout(sending, timeoutMs, { clock });
        if (r.ok) return classifyStatus(r.value.statusCode);
        abort.abort();
        return {
          ok: false,
          error: SendFailures.make("timeout", `no answer within ${timeoutMs} ms`),
        };
      } catch (e) {
        return classifyThrown(e);
      }
    },
  };
}

/** web-push rejects with a WebPushError carrying statusCode for a non-2xx answer, else a socket error. */
export function classifyThrown(e: unknown): SendResult {
  const status: unknown =
    typeof e === "object" && e !== null ? Reflect.get(e, "statusCode") : undefined;
  if (typeof status === "number") return classifyStatus(status);
  if (e instanceof Error && e.message === "Socket timeout")
    return { ok: false, error: SendFailures.make("timeout", "the socket timed out", {}, e) };
  const code = errorCode(e);
  return {
    ok: false,
    error: SendFailures.make(
      "network",
      code === undefined ? "the send failed" : `the send failed: ${code}`,
      {},
      e,
    ),
  };
}
