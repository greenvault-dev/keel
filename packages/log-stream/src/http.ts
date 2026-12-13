// HTTP answers of the stream and ingest endpoints. The status table is an http-guard ErrorCatalog, so
// every refusal is http-guard's ErrorBody response (no-store, JSON with charset).
import {
  defineErrorCatalog,
  type ErrorCatalog,
  HTTP_STATUS,
  readCappedText,
} from "@keel-kit/http-guard";
import { err, type Result } from "@keel-kit/result";
import { type StreamFailure, StreamFailures } from "./wire.ts";

/**
 * The status of every refusal; a missing kind fails the typecheck. A kind http-guard also names takes its
 * status from HTTP_STATUS.
 */
export const streamErrors: ErrorCatalog<StreamFailure> = defineErrorCatalog<StreamFailure>(
  StreamFailures,
  {
    bad_cursor: 400,
    wire_unsupported: 400,
    gone: 410,
    malformed_json: HTTP_STATUS.malformed_json,
    invalid_body: HTTP_STATUS.invalid_body,
    unauthorized: HTTP_STATUS.unauthorized,
    forbidden: HTTP_STATUS.forbidden,
    body_too_large: HTTP_STATUS.body_too_large,
    unavailable: HTTP_STATUS.unavailable,
  },
);

/** The refusal as a response: its status and the ErrorBody of result/http, never a cause. */
export function errorResponse(f: StreamFailure): Response {
  return streamErrors.response(f);
}

/** A 503 for a failure of the server's own store, hub or authorize. */
export function unavailableResponse(): Response {
  return errorResponse(
    StreamFailures.make("unavailable", "the log is unavailable; try again later"),
  );
}

/**
 * Throws RangeError unless `max` is a finite whole number from 0: NaN or a negative cap would turn every
 * comparison false and switch the cap off.
 */
export function checkBodyCap(max: number): void {
  if (!Number.isSafeInteger(max) || max < 0)
    throw new RangeError(`maxBodyBytes ${max} must be a whole number from 0`);
}

/**
 * The request body as text under http-guard's capped read, its refusal as this endpoint's
 * `body_too_large`.
 */
export async function readCappedBody(
  request: Request,
  max: number,
): Promise<Result<string, Extract<StreamFailure, { kind: "body_too_large" }>>> {
  const text = await readCappedText(request, max);
  return text.ok
    ? text
    : err(StreamFailures.make("body_too_large", `the body exceeds ${max} bytes`, {}, text.error));
}
