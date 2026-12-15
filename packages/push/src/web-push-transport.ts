/// <reference types="node" />
// The web-push transport: vets the endpoint again, encrypts and signs through web-push, and classifies
// the answer under a deadline.

import type {
  ClientRequest,
  RequestOptions as HttpRequestOptions,
  IncomingMessage,
} from "node:http";
import { request as httpsRequest } from "node:https";
import { type Clock, errorCode, systemClock, withTimeout } from "@keel-kit/base";
import { type Logger, noopLogger } from "@keel-kit/log";
import { InvariantError } from "@keel-kit/result/invariant";
import { generateRequestDetails } from "web-push";
import {
  classifyStatus,
  isCertificateCode,
  type PushTransport,
  SendFailures,
  type SendResult,
  vetSend,
} from "./send.ts";
import { checkHostSuffixes, type ParseSubscriptionOptions } from "./subscription.ts";
import type { Vapid } from "./vapid.ts";
import type { WebPushAnswer, WebPushLib } from "./web-push-lib.ts";

export type { WebPushAnswer, WebPushLib } from "./web-push-lib.ts";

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
 * web-push as a WebPushLib: web-push encrypts and signs (generateRequestDetails), and keel posts the request
 * itself so that it answers as soon as the push service's status line and headers arrive. web-push's own
 * sendNotification waits for the whole response body, so a service that accepts with 201 and then drips its
 * body would end as a timeout, and durable delivery would send the accepted push again. Each send has a
 * connection of its own, closed once the status is in or when the transport's deadline aborts it, so no
 * request or response buffer lives on after the deadline. The cost is one connection per send, none reused.
 */
export function webPushLib(): WebPushLib {
  return {
    sendNotification(subscription, payload, { signal, timeout, ...options }) {
      let details: ReturnType<typeof generateRequestDetails>;
      try {
        details = generateRequestDetails(subscription, payload, { ...options, timeout });
      } catch (e) {
        return Promise.reject(e);
      }
      return postForStatus(details, { timeout, signal });
    },
  };
}

/** The part of node's request function that postForStatus uses: https.request, or http.request in tests. */
export type RequestFn = (
  url: URL,
  options: HttpRequestOptions,
  onResponse: (res: IncomingMessage) => void,
) => ClientRequest;

/**
 * Posts a prepared Web Push request and resolves with the status (and a Retry-After header) once the headers
 * arrive; the body is not read. Rejects with Error("Socket timeout") when the socket idles past `timeout`, with the abort reason when
 * `signal` aborts, and with the socket error otherwise. Internal; exported for its tests.
 */
export function postForStatus(
  details: {
    endpoint: string;
    method: string;
    headers: Record<string, string>;
    body: Buffer | null;
  },
  o: { timeout: number; signal: AbortSignal },
  request: RequestFn = httpsRequest,
): Promise<WebPushAnswer> {
  return new Promise<WebPushAnswer>((resolve, reject) => {
    const req = request(
      new URL(details.endpoint),
      // agent false: a connection of this request's own, never pooled.
      { method: details.method, headers: details.headers, agent: false, signal: o.signal },
      (res) => {
        const retryAfter = res.headers["retry-after"];
        resolve(
          retryAfter === undefined
            ? { statusCode: res.statusCode ?? 0 }
            : { statusCode: res.statusCode ?? 0, retryAfter },
        );
        // Answered: the body is never read, so the connection is closed rather than drained.
        res.destroy();
      },
    );
    req.setTimeout(o.timeout, () => req.destroy(new Error("Socket timeout")));
    req.on("error", reject);
    if (details.body === null) req.end();
    else req.end(details.body);
  });
}

/**
 * A PushTransport over web-push. Before any send it runs vetSend: the options are checked (a bug throws),
 * the subscription is vetted again with the same options as parseSubscription (a refused one is `gone`, so
 * the notifier removes it, and nothing is sent). A payload that fails payloadProblem is rejected
 * with 400 and one over PUSH_PAYLOAD_MAX_BYTES with 413. The original JSON goes on the wire. 2xx is sent, 404 and 410 gone, 408, 429 and 5xx retryable (with the service's Retry-After as
 * retryAfterMs), other statuses permanent; no answer within timeoutMs is `timeout` (the request is then
 * aborted), a refused TLS certificate `certificate` (permanent), any other socket error `network`, both with
 * node's error code. A malformed extra suffix throws here, at construction.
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
        if (r.ok) return classifyStatus(r.value.statusCode, r.value.retryAfter, clock.now());
        abort.abort();
        return {
          ok: false,
          error: SendFailures.make("timeout", `no answer within ${timeoutMs} ms`),
        };
      } catch (e) {
        return classifyThrown(e, clock.now());
      }
    },
  };
}

/**
 * web-push rejects with a WebPushError carrying statusCode and headers for a non-2xx answer, else a socket
 * error: a refused certificate is `certificate`, anything else `network`, each with node's code.
 */
export function classifyThrown(e: unknown, now?: number): SendResult {
  const isObject = typeof e === "object" && e !== null;
  const status: unknown = isObject ? Reflect.get(e, "statusCode") : undefined;
  if (typeof status === "number") return classifyStatus(status, retryAfterOf(e), now);
  if (e instanceof Error && e.message === "Socket timeout")
    return { ok: false, error: SendFailures.make("timeout", "the socket timed out", {}, e) };
  const code = errorCode(e);
  if (code !== undefined && isCertificateCode(code))
    return {
      ok: false,
      error: SendFailures.make(
        "certificate",
        `the push service's TLS certificate was refused: ${code} (for a local service with a self-signed certificate, start node with NODE_EXTRA_CA_CERTS naming its PEM file)`,
        { code },
        e,
      ),
    };
  return {
    ok: false,
    error:
      code === undefined
        ? SendFailures.make("network", "the send failed", {}, e)
        : SendFailures.make("network", `the send failed: ${code}`, { code }, e),
  };
}

/** The Retry-After header of a WebPushError-like rejection, when it has one. */
function retryAfterOf(e: unknown): string | undefined {
  if (typeof e !== "object" || e === null) return undefined;
  const headers: unknown = Reflect.get(e, "headers");
  if (typeof headers !== "object" || headers === null) return undefined;
  const value: unknown = Reflect.get(headers, "retry-after");
  return typeof value === "string" ? value : undefined;
}
