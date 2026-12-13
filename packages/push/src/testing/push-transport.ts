// push/testing/push-transport (neutral): a scripted PushTransport. It runs the same vetSend step as
// webPushTransport (options, subscription, payload size), then answers from its script with the same
// classification.

import type { PushPayload } from "../payload.ts";
import {
  classifyStatus,
  type PushTransport,
  SendFailures,
  type SendOptions,
  type SendResult,
  vetSend,
} from "../send.ts";
import {
  checkHostSuffixes,
  type ParseSubscriptionOptions,
  type PushSubscriptionInput,
} from "../subscription.ts";

/**
 * One scripted answer: an HTTP status of the push service, a status with its Retry-After header (whole
 * seconds or an HTTP date), a socket failure, a refused TLS certificate, or no answer in time.
 */
export type ScriptedAnswer =
  | number
  | { status: number; retryAfter: string }
  | "network"
  | "certificate"
  | "timeout";

export interface FakeSend {
  to: PushSubscriptionInput;
  payload: PushPayload;
  options?: SendOptions;
}

export interface FakePushTransport extends PushTransport {
  /** Every send that reached the (fake) wire, in order. */
  readonly sends: readonly FakeSend[];
  /** Queues answers for the next sends; once the queue is empty, the script's default applies. */
  answer(...answers: ScriptedAnswer[]): void;
}

/**
 * A fake transport. `script` is a queue of answers or a function of the subscription (by endpoint, for
 * per-device answers); without one, every send answers 201. `o` vets as webPushTransport's options do; a
 * malformed extra suffix throws here, at construction.
 */
export function fakePushTransport(
  script?: readonly ScriptedAnswer[] | ((to: PushSubscriptionInput) => ScriptedAnswer),
  o?: ParseSubscriptionOptions,
): FakePushTransport {
  const queue: ScriptedAnswer[] = Array.isArray(script) ? [...script] : [];
  const byDevice = typeof script === "function" ? script : undefined;
  const sends: FakeSend[] = [];
  const vetting: ParseSubscriptionOptions = {};
  if (o?.extraHostSuffixes !== undefined)
    vetting.extraHostSuffixes = checkHostSuffixes(o.extraHostSuffixes);
  if (o?.allowLocal !== undefined) vetting.allowLocal = o.allowLocal;
  return {
    sends,
    answer(...answers) {
      queue.push(...answers);
    },
    send(to, payload, options) {
      try {
        const vetted = vetSend(to, payload, options, vetting);
        if (!vetted.ok) return Promise.resolve(vetted.result);
      } catch (e) {
        return Promise.reject(e);
      }
      sends.push(options === undefined ? { to, payload } : { to, payload, options });
      const a = queue.shift() ?? byDevice?.(to) ?? 201;
      return Promise.resolve(answerOf(a));
    },
  };
}

function answerOf(a: ScriptedAnswer): SendResult {
  if (typeof a === "object") return classifyStatus(a.status, a.retryAfter);
  if (a === "network")
    return {
      ok: false,
      error: SendFailures.make("network", "scripted network failure", { code: "ECONNRESET" }),
    };
  if (a === "certificate")
    return {
      ok: false,
      error: SendFailures.make("certificate", "scripted certificate refusal", {
        code: "DEPTH_ZERO_SELF_SIGNED_CERT",
      }),
    };
  if (a === "timeout")
    return { ok: false, error: SendFailures.make("timeout", "scripted timeout") };
  return classifyStatus(a);
}
