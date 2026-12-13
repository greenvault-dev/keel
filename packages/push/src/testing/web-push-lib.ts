// push/testing/web-push-lib (neutral): a scripted WebPushLib that answers as web-push does, so
// webPushTransport runs without the network.

import type { WebPushLib } from "../web-push-lib.ts";
import type { ScriptedAnswer } from "./push-transport.ts";

/** One scripted answer of the lib: as the push transport's, plus "hang" (never answers until aborted). */
export type LibAnswer = ScriptedAnswer | "hang";

export type LibCall = Parameters<WebPushLib["sendNotification"]>;

export interface FakeWebPushLib extends WebPushLib {
  /** Every call, in order. */
  readonly calls: readonly LibCall[];
  /** Queues answers for the next calls; once the queue is empty, every call answers 201. */
  answer(...answers: LibAnswer[]): void;
}

/**
 * Answers as web-push does: resolves with the status on 2xx, rejects with a WebPushError-like error that
 * carries statusCode and headers (Retry-After when scripted) otherwise, rejects with a socket error
 * (ECONNRESET) for "network", node's self-signed certificate error (DEPTH_ZERO_SELF_SIGNED_CERT) for
 * "certificate" and web-push's "Socket timeout" for "timeout". A "hang" stays pending until the call's signal aborts, then rejects as
 * web-push does when its request is destroyed.
 */
export function fakeWebPushLib(): FakeWebPushLib {
  const calls: LibCall[] = [];
  const queue: LibAnswer[] = [];
  return {
    calls,
    answer(...answers) {
      queue.push(...answers);
    },
    sendNotification(...args) {
      calls.push(args);
      const a = queue.shift() ?? 201;
      if (a === "hang") {
        const { signal } = args[2];
        return new Promise((_, reject) => {
          const end = (): void => reject(socketError("ECONNRESET", "socket hang up"));
          if (signal.aborted) end();
          else signal.addEventListener("abort", end, { once: true });
        });
      }
      if (a === "network") return Promise.reject(socketError("ECONNRESET", "read ECONNRESET"));
      if (a === "certificate")
        return Promise.reject(
          socketError("DEPTH_ZERO_SELF_SIGNED_CERT", "self-signed certificate"),
        );
      if (a === "timeout") return Promise.reject(new Error("Socket timeout"));
      const status = typeof a === "number" ? a : a.status;
      const headers: Record<string, string> =
        typeof a === "number" ? {} : { "retry-after": a.retryAfter };
      if (status >= 200 && status <= 299) return Promise.resolve({ statusCode: status });
      return Promise.reject(
        Object.assign(new Error("Received unexpected response code"), {
          statusCode: status,
          headers,
        }),
      );
    },
  };
}

function socketError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}
