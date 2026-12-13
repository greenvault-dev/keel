// The HTTP failure kinds, and the catalog that turns any failure into a status and result/http's ErrorBody.
import { type Random, randomToken } from "@keel-kit/base";
import {
  defineFailures,
  type FailureBase,
  type FailureOf,
  type Failures,
  invariant,
} from "@keel-kit/result";
import { toErrorBody } from "@keel-kit/result/http";
import { z } from "zod";

export const HttpFailures: Failures<{
  unauthorized: {};
  forbidden: {};
  cross_origin_forbidden: {};
  origin_not_allowed: {};
  host_forbidden: {};
  unsupported_content_type: {};
  body_too_large: {};
  bad_request: {};
  malformed_json: {};
  invalid_body: { field?: string };
  rate_limited: { retryAfterSeconds: number };
  not_found: {};
  conflict: {};
  unavailable: {};
  internal: {};
}> = defineFailures({
  unauthorized: z.object({}),
  forbidden: z.object({}),
  cross_origin_forbidden: z.object({}),
  origin_not_allowed: z.object({}),
  host_forbidden: z.object({}),
  unsupported_content_type: z.object({}),
  body_too_large: z.object({}),
  bad_request: z.object({}),
  malformed_json: z.object({}),
  invalid_body: z.object({ field: z.string().exactOptional() }),
  rate_limited: z.object({ retryAfterSeconds: z.number() }),
  not_found: z.object({}),
  conflict: z.object({}),
  unavailable: z.object({}),
  internal: z.object({}),
});
export type HttpFailure = FailureOf<typeof HttpFailures>;
export type HttpFailureKind = HttpFailure["kind"];

/** The fixed message of each kind, for refusals the package makes itself and for anything thrown. */
export const HTTP_MESSAGES: { readonly [K in HttpFailureKind]: string } = {
  unauthorized: "authentication required",
  forbidden: "forbidden",
  cross_origin_forbidden: "cross-origin request refused",
  origin_not_allowed: "origin not allowed",
  host_forbidden: "host not allowed",
  unsupported_content_type: "the body must be JSON",
  body_too_large: "the body is too large",
  bad_request: "bad request",
  malformed_json: "the body is not valid JSON",
  invalid_body: "the body is invalid",
  rate_limited: "too many requests",
  not_found: "not found",
  conflict: "conflict",
  unavailable: "temporarily unavailable",
  internal: "internal error",
};

/** Maps each failure of F to a status and a JSON ErrorBody response. */
export interface ErrorCatalog<F extends FailureBase> {
  status(f: F): number;
  /**
   * JSON toErrorBody(f, { requestId }), with Cache-Control: no-store, Retry-After from a retryAfterSeconds
   * payload (whole seconds, rounded up) and X-Request-Id when a requestId is given.
   */
  response(f: F, o?: { requestId?: string }): Response;
  /**
   * Whether `value` is a failure of F: its failure set's shape check (result's `Failures.is`, payload schema
   * included) passes and the catalog maps its kind.
   */
  handles(value: unknown): value is F;
}

/** What a catalog needs of a failure set: result's `Failures.is`. */
export interface FailureSet<F extends FailureBase> {
  is(value: unknown): value is F;
}

export const REQUEST_ID_HEADER = "x-request-id";

/**
 * A catalog over the failure set(s) F comes from, with the status of every kind of F; a status outside 100 to
 * 599 is a bug and throws. An app's catalog lists HttpFailures next to its own set and spreads HTTP_STATUS.
 */
export function defineErrorCatalog<F extends FailureBase>(
  failures: FailureSet<F> | readonly FailureSet<F>[],
  status: {
    readonly [K in F["kind"]]: number;
  },
): ErrorCatalog<F> {
  const sets: readonly FailureSet<F>[] = "is" in failures ? [failures] : failures;
  const table: Readonly<Record<string, number>> = status;
  for (const [kind, s] of Object.entries(table))
    invariant(
      Number.isInteger(s) && s >= 100 && s <= 599,
      `status of ${kind} is not an HTTP status`,
    );
  const statusOf = (f: FailureBase): number => {
    const s = table[f.kind];
    invariant(s !== undefined, `the catalog has no status for ${f.kind}`);
    return s;
  };
  return {
    status: statusOf,
    handles(value): value is F {
      return sets.some((set) => set.is(value) && Object.hasOwn(table, value.kind));
    },
    response(f, o) {
      const body = toErrorBody(
        f,
        o?.requestId === undefined ? undefined : { requestId: o.requestId },
      );
      const headers = new Headers({
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      if (body.retryAfterSeconds !== undefined)
        headers.set("retry-after", String(body.retryAfterSeconds));
      if (o?.requestId !== undefined) headers.set(REQUEST_ID_HEADER, o.requestId);
      return new Response(JSON.stringify(body), { status: statusOf(f), headers });
    },
  };
}

/** The status of every HttpFailures kind. */
export const HTTP_STATUS: { readonly [K in HttpFailureKind]: number } = {
  unauthorized: 401,
  forbidden: 403,
  cross_origin_forbidden: 403,
  origin_not_allowed: 403,
  host_forbidden: 403,
  unsupported_content_type: 415,
  body_too_large: 413,
  bad_request: 400,
  malformed_json: 400,
  invalid_body: 400,
  rate_limited: 429,
  not_found: 404,
  conflict: 409,
  unavailable: 503,
  internal: 500,
};

/** The default catalog: HttpFailures at HTTP_STATUS. An app's own catalog spreads HTTP_STATUS into its map. */
export const httpErrorCatalog: ErrorCatalog<HttpFailure> = defineErrorCatalog(
  HttpFailures,
  HTTP_STATUS,
);

/**
 * One HttpFailure of a payload-free `kind` with its fixed message. invalid_body and rate_limited carry a
 * payload: build them with `HttpFailures.make(kind, HTTP_MESSAGES[kind], { field })` (or `{ retryAfterSeconds }`).
 */
export function httpFailure(
  kind: Exclude<HttpFailureKind, "rate_limited" | "invalid_body">,
): HttpFailure {
  return HttpFailures.make(kind, HTTP_MESSAGES[kind], {});
}

/** The size request ids are minted at: 16 random bytes, 22 base64url characters. */
export const REQUEST_ID_BYTES = 16;
const INCOMING_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * The request id: the incoming X-Request-Id when the peer is a trusted proxy and the id is 1 to 128 of
 * A-Z a-z 0-9 . _ : - (so it is safe in a header and a log line); otherwise a fresh random token.
 */
export function requestIdFor(headers: Headers, peerTrusted: boolean, random: Random): string {
  const incoming = headers.get(REQUEST_ID_HEADER);
  if (peerTrusted && incoming !== null && INCOMING_ID.test(incoming)) return incoming;
  return randomToken(random, REQUEST_ID_BYTES);
}
