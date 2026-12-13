// HTTP answers of the stream and ingest endpoints. The status table is an http-guard ErrorCatalog, so
// every refusal is http-guard's ErrorBody response (no-store, JSON with charset).
import { nameProblem } from "@keel-kit/event-log";
import { defineErrorCatalog, type ErrorCatalog, HTTP_STATUS, readJson } from "@keel-kit/http-guard";
import { assertNever, err, InvariantError, type Result } from "@keel-kit/result";
import { z } from "zod";
import { type StreamFailure, StreamFailures } from "./wire.ts";

/**
 * The status of every refusal; a missing kind fails the typecheck. A kind http-guard also names takes its
 * status from HTTP_STATUS.
 */
export const streamErrors: ErrorCatalog<StreamFailure> = defineErrorCatalog<StreamFailure>(
  StreamFailures,
  {
    bad_cursor: 400,
    bad_scope: 400,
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

/**
 * The refusal of a scope no log store can hold (event-log's nameProblem), or undefined for a scope every
 * store holds. Left to the store, such a scope throws InvariantError, which an endpoint answers as 503 and
 * every caller retries as an outage; it is the caller's mistake, so it is refused at the boundary.
 */
export function scopeRefusal(scope: string): StreamFailure | undefined {
  const problem = nameProblem(scope);
  return problem === undefined
    ? undefined
    : StreamFailures.make("bad_scope", `the scope ${problem}`);
}

/** A 503 for a failure of the server's own store, hub or authorize. */
export function unavailableResponse(): Response {
  return errorResponse(
    StreamFailures.make("unavailable", "the log is unavailable; try again later"),
  );
}

/**
 * Throws InvariantError unless `max` is a finite whole number from 0: NaN or a negative cap would turn every
 * comparison false and switch the cap off.
 */
export function checkBodyCap(max: number): void {
  if (!Number.isSafeInteger(max) || max < 0)
    throw new InvariantError(`maxBodyBytes ${max} must be a whole number from 0`);
}

/**
 * The message of the first schema issue when it is one of this package's own refinements (a custom issue,
 * such as text no log store can hold): it says what is wrong better than "the body is not …". Shape
 * misfits keep the generic message, since zod's wording is not this package's.
 */
function ownWords(cause: unknown): string | undefined {
  if (!(cause instanceof z.ZodError)) return undefined;
  const first = cause.issues[0];
  return first?.code === "custom" ? first.message : undefined;
}

/**
 * The request body parsed by http-guard's readJson under the byte cap and checked against `schema`, its
 * refusals as this endpoint's own: `body_too_large`, `malformed_json`, and `invalid_body` carrying the
 * field readJson names, with `what` (the shape the body should have) in the message, or the package's own
 * words for a refinement it failed.
 */
export async function readJsonBody<T>(
  request: Request,
  max: number,
  schema: z.ZodType<T>,
  what: string,
): Promise<
  Result<T, Extract<StreamFailure, { kind: "body_too_large" | "malformed_json" | "invalid_body" }>>
> {
  const read = await readJson(request, max, schema);
  if (read.ok) return read;
  const f = read.error;
  switch (f.kind) {
    case "body_too_large":
      return err(StreamFailures.make("body_too_large", `the body exceeds ${max} bytes`, {}, f));
    case "malformed_json":
      return err(StreamFailures.make("malformed_json", "the body is not JSON", {}, f));
    case "invalid_body":
      return err(
        StreamFailures.make(
          "invalid_body",
          ownWords(f.cause) ?? `the body is not ${what}`,
          f.field === undefined ? {} : { field: f.field },
          f,
        ),
      );
    default:
      return assertNever(f, "readJson failure");
  }
}
