// HTTP answers of the stream and ingest endpoints. The status table is an http-guard ErrorCatalog, so
// every refusal is http-guard's ErrorBody response (no-store, JSON with charset).
import { defineErrorCatalog, type ErrorCatalog } from "@keel-kit/http-guard";
import { err, ok, type Result } from "@keel-kit/result";
import { type StreamFailure, StreamFailures } from "./wire.ts";

/** The status of every refusal; a missing kind fails the typecheck. */
export const streamErrors: ErrorCatalog<StreamFailure> = defineErrorCatalog<StreamFailure>(
  StreamFailures,
  {
    bad_cursor: 400,
    malformed_json: 400,
    invalid_body: 400,
    wire_unsupported: 400,
    unauthorized: 401,
    forbidden: 403,
    gone: 410,
    body_too_large: 413,
    unavailable: 503,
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
 * KEPT COPY of http-guard's internal capBody, which its root does not export: reads the request body as
 * text, refusing more than max bytes. A Content-Length above it is refused at once, and a body without one
 * is cancelled as soon as the running count passes the cap, so nothing past it is buffered. Fold into
 * http-guard once it exports a capped read.
 */
export async function readCappedText(
  request: Request,
  max: number,
): Promise<Result<string, Extract<StreamFailure, { kind: "body_too_large" }>>> {
  const tooLarge = () =>
    err(StreamFailures.make("body_too_large", `the body exceeds ${max} bytes`));
  const declared = request.headers.get("content-length");
  if (declared !== null && /^[0-9]+$/.test(declared) && Number(declared) > max) return tooLarge();
  const body = request.body;
  if (body === null) return ok("");
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => {});
        return tooLarge();
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.byteLength;
  }
  return ok(new TextDecoder().decode(all));
}
