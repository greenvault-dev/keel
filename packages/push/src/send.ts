// The send seams and their vocabulary, neutral so the notifier, the durable steps and the fakes share
// them. ./server re-exports them with the web-push transport.

import { type Logger, noopLogger } from "@keel-kit/log";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  ok,
  type Result,
} from "@keel-kit/result";
import { InvariantError } from "@keel-kit/result/invariant";
import { z } from "zod";
import {
  PUSH_PAYLOAD_MAX_BYTES,
  type PushPayload,
  payloadBytes,
  payloadProblem,
} from "./payload.ts";
import {
  endpointHost,
  type ParseSubscriptionOptions,
  type PushSubscriptionInput,
  parseSubscription,
} from "./subscription.ts";

/** RFC 8030 urgency values. */
export const URGENCIES = ["very-low", "low", "normal", "high"] as const;
export type Urgency = (typeof URGENCIES)[number];

/**
 * Why a send failed. rejected: the push service answered with a status that is neither sent nor gone;
 * `retryAfterMs` is its Retry-After header, when it sent a valid one. timeout: no answer in time. network: a
 * socket failure, with node's error code when there was one (ECONNREFUSED, ECONNRESET, ENOTFOUND, ...).
 * certificate: the push service's TLS certificate was refused (self-signed, expired, wrong host); `code` is
 * node's, for example DEPTH_ZERO_SELF_SIGNED_CERT. It does not pass on a later try, so it is not retryable.
 */
export const SendFailures: Failures<{
  rejected: { status: number; retryable: boolean; retryAfterMs?: number };
  timeout: {};
  network: { code?: string };
  certificate: { code: string };
}> = defineFailures({
  rejected: z.object({
    status: z.number(),
    retryable: z.boolean(),
    retryAfterMs: z.number().int().nonnegative().exactOptional(),
  }),
  timeout: z.object({}),
  network: z.object({ code: z.string().exactOptional() }),
  certificate: z.object({ code: z.string() }),
});
export type SendFailure = FailureOf<typeof SendFailures>;

/**
 * What one send came to: delivered to the push service, or the subscription is gone: the push service
 * answered 404 or 410, or the transport refused the stored subscription itself (it fails the checks of
 * parseSubscription), so it can never take a push from this server. Either way the caller removes it.
 */
export type SendResult = Result<"sent" | "gone", SendFailure>;

export interface SendOptions {
  /** How long the push service keeps an undelivered message. Default 86 400 (one day). */
  ttlS?: number;
  /** Default "normal". */
  urgency?: Urgency;
  /** A collapse key on the push service: 1 to 32 base64url characters. */
  topic?: string;
}

/**
 * Sends one payload to one subscription and classifies the answer. Never throws for a failed send; a
 * malformed SendOptions is a bug and throws (checkSendOptions).
 */
export interface PushTransport {
  send(to: PushSubscriptionInput, p: PushPayload, o?: SendOptions): Promise<SendResult>;
}

/** An owner's subscriptions, one per device. */
export interface SubscriptionStore {
  /** Adds or replaces the subscription of (owner, deviceId). */
  upsert(owner: string, deviceId: string, s: PushSubscriptionInput): Promise<void>;
  /** Removes it; removing one that does not exist is no error. */
  remove(owner: string, deviceId: string): Promise<void>;
  list(owner: string): Promise<{ deviceId: string; subscription: PushSubscriptionInput }[]>;
  /**
   * Records the outcome of a send at `at` (epoch ms). Unknown devices are ignored. The notifier notes a
   * gone outcome before it removes the device.
   */
  noteResult(owner: string, deviceId: string, r: SendResult, at: number): Promise<void>;
}

/**
 * The one classification of a push service's HTTP status: 2xx sent; 404 and 410 gone; 408, 429 and 5xx
 * retryable; any other status a permanent refusal. A retryable refusal carries the service's Retry-After
 * header as retryAfterMs, read against `now` (epoch ms) when it is a date.
 */
export function classifyStatus(status: number, retryAfter?: string, now?: number): SendResult {
  if (status >= 200 && status <= 299) return ok("sent");
  if (status === 404 || status === 410) return ok("gone");
  const retryable = status === 408 || status === 429 || (status >= 500 && status <= 599);
  const waitMs = retryable ? retryAfterMs(retryAfter, now ?? Date.now()) : undefined;
  const message = `the push service answered ${status}`;
  return err(
    waitMs === undefined
      ? SendFailures.make("rejected", message, { status, retryable })
      : SendFailures.make("rejected", `${message}, retry after ${waitMs} ms`, {
          status,
          retryable,
          retryAfterMs: waitMs,
        }),
  );
}

const DELTA_SECONDS = /^\d{1,10}$/;

/**
 * A Retry-After header as a wait in ms: whole seconds, or an HTTP date read against `now` (a date in the past
 * is 0). Undefined when the header is absent or malformed.
 */
export function retryAfterMs(header: string | undefined, now: number): number | undefined {
  if (header === undefined) return undefined;
  const text = header.trim();
  if (DELTA_SECONDS.test(text)) return Number(text) * 1000;
  // An HTTP date names its weekday: this keeps Date.parse from reading a bare number as a year.
  if (!/^[A-Za-z]{3},/.test(text)) return undefined;
  const at = Date.parse(text);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

// Node's codes for a peer certificate it refused (OpenSSL's verify errors and node's own host check). The
// TLS handshake itself failing for other reasons stays network: a middlebox can cause that for a while.
const CERTIFICATE_CODES: ReadonlySet<string> = new Set([
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_DECRYPT_CERT_SIGNATURE",
  "UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY",
  "CERT_SIGNATURE_FAILURE",
  "CERT_NOT_YET_VALID",
  "CERT_HAS_EXPIRED",
  "ERROR_IN_CERT_NOT_BEFORE_FIELD",
  "ERROR_IN_CERT_NOT_AFTER_FIELD",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "CERT_CHAIN_TOO_LONG",
  "CERT_REVOKED",
  "INVALID_CA",
  "PATH_LENGTH_EXCEEDED",
  "INVALID_PURPOSE",
  "CERT_UNTRUSTED",
  "CERT_REJECTED",
  "HOSTNAME_MISMATCH",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

/** Whether node's error code says the peer's TLS certificate was refused. */
export function isCertificateCode(code: string): boolean {
  return CERTIFICATE_CODES.has(code);
}

/**
 * The refusal of a send that never reached the wire, not retryable: 400 for a payload the worker's schema
 * would refuse, 413 for a payload too large.
 */
export function refusedLocally(message: string, status: number): SendResult {
  return err(SendFailures.make("rejected", message, { status, retryable: false }));
}

/**
 * Whether a failed send may succeed later: a timeout, a socket failure, or a retryable status. A refused
 * certificate is not: it stays refused until the server's trust or the service's certificate changes.
 */
export function isRetryable(e: SendFailure): boolean {
  if (e.kind === "rejected") return e.retryable;
  return e.kind !== "certificate";
}

const TOPIC = /^[A-Za-z0-9_-]{1,32}$/;
const URGENCY_SET: ReadonlySet<string> = new Set(URGENCIES);

/** Whether a topic is one a push service takes. */
export function isTopic(topic: string): boolean {
  return TOPIC.test(topic);
}

/**
 * The one check of SendOptions, run by every transport before anything else: ttlS a whole number >= 0, a
 * known urgency, a topic of 1 to 32 base64url characters. A malformed option is a bug and throws.
 */
export function checkSendOptions(o: SendOptions | undefined): void {
  if (o === undefined) return;
  if (o.ttlS !== undefined && (!Number.isSafeInteger(o.ttlS) || o.ttlS < 0))
    throw new InvariantError("push: ttlS must be a whole number >= 0");
  if (o.urgency !== undefined && !URGENCY_SET.has(o.urgency))
    throw new InvariantError(`push: urgency must be one of ${URGENCIES.join(", ")}`);
  if (o.topic !== undefined && !isTopic(o.topic))
    throw new InvariantError("push: a topic is 1 to 32 base64url characters");
}

/**
 * What every transport does before the wire, in one place: checks the options (a bug throws), vets the
 * subscription again with the transport's own options (a refused one is `gone`, logged by host as
 * push.endpoint_refused), refuses a payload the worker's pushPayloadSchema would refuse (payloadProblem:
 * rejected 400, logged as push.payload_invalid), and one over PUSH_PAYLOAD_MAX_BYTES (rejected 413, logged
 * as push.payload_too_large). Both refusals are permanent: a device would show nothing. Returns the vetted subscription, or the result to answer without sending.
 */
export function vetSend(
  to: PushSubscriptionInput,
  p: PushPayload,
  o: SendOptions | undefined,
  vetting: ParseSubscriptionOptions,
  logger: Logger = noopLogger,
): { ok: true; to: PushSubscriptionInput } | { ok: false; result: SendResult } {
  checkSendOptions(o);
  const vetted = parseSubscription(to, vetting);
  if (!vetted.ok) {
    logger.warn("push.endpoint_refused", {
      host: endpointHost(to.endpoint),
      kind: vetted.error.kind,
    });
    return { ok: false, result: ok("gone") };
  }
  const problem = payloadProblem(p);
  if (problem !== undefined) {
    logger.warn("push.payload_invalid", { host: endpointHost(to.endpoint), problem });
    return { ok: false, result: refusedLocally(`the payload is invalid: ${problem}`, 400) };
  }
  const bytes = payloadBytes(p);
  if (bytes > PUSH_PAYLOAD_MAX_BYTES) {
    logger.warn("push.payload_too_large", { host: endpointHost(to.endpoint), bytes });
    return { ok: false, result: refusedLocally(`the payload is ${bytes} bytes`, 413) };
  }
  return { ok: true, to: vetted.value };
}
