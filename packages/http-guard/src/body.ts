// A request body under a byte cap, as a stream that errors once the cap is passed.
import { HTTP_MESSAGES, HttpFailures } from "./errors.ts";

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
