// A request body under a byte cap: as a stream that errors once the cap is passed, or read whole as text.
import { err, invariant, ok, type Result } from "@keel-kit/result";
import { HTTP_MESSAGES, type HttpFailure, HttpFailures } from "./errors.ts";

/**
 * The default request body cap of guard() and toRequest(): 1 MiB. An estimate sized for JSON APIs, not
 * measured; uploads pass their own.
 */
export const DEFAULT_BODY_LIMIT_BYTES = 1_048_576;

/**
 * Passes `source` through until more than `limit` bytes went by, then errors the stream and cancels the
 * source. The error is an Error whose `cause` is an HttpFailures body_too_large failure: hono 4 hands only
 * Error instances to onError, and errorHandler answers the cause (413) on either major.
 */
export function capBody(
  source: ReadableStream<Uint8Array>,
  limit: number,
): ReadableStream<Uint8Array> {
  let seen = 0;
  return source.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > limit)
          controller.error(
            new Error(HTTP_MESSAGES.body_too_large, {
              cause: HttpFailures.make("body_too_large", HTTP_MESSAGES.body_too_large),
            }),
          );
        else controller.enqueue(chunk);
      },
    }),
  );
}

/** The failure of a body over its cap. */
export type BodyTooLarge = Extract<HttpFailure, { kind: "body_too_large" }>;

const tooLarge = (): Result<never, BodyTooLarge> =>
  err(HttpFailures.make("body_too_large", HTTP_MESSAGES.body_too_large));

const isBodyTooLarge = (value: unknown): value is BodyTooLarge =>
  HttpFailures.is(value) && value.kind === "body_too_large";

/**
 * The request body as text (UTF-8, as Response.text() decodes it), refusing more than `limit` bytes with
 * `body_too_large`. A Content-Length above the cap is refused before anything is read, and a body without
 * one is cancelled as soon as the running count passes the cap (capBody), so nothing past it is buffered. A
 * request without a body reads as "". Any other failure of the body stream rejects unchanged. A limit that
 * is not a whole number from 0 is a bug and throws.
 */
export async function readCappedText(
  request: Request,
  limit: number,
): Promise<Result<string, BodyTooLarge>> {
  invariant(Number.isSafeInteger(limit) && limit >= 0, "readCappedText needs a whole limit >= 0");
  const declared = request.headers.get("content-length");
  if (declared !== null && /^[0-9]+$/.test(declared) && Number(declared) > limit) return tooLarge();
  const body = request.body;
  if (body === null) return ok("");
  try {
    return ok(await new Response(capBody(body, limit)).text());
  } catch (e) {
    if (e instanceof Error && isBodyTooLarge(e.cause)) return err(e.cause);
    throw e;
  }
}
