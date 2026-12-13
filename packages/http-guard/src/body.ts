// A request body under a byte cap: as a stream that errors once the cap is passed, or read whole as text or JSON.
import { err, invariant, ok, type Result } from "@keel-kit/result";
import type { z } from "zod";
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

/** The failure of a body that is not JSON. */
export type MalformedJson = Extract<HttpFailure, { kind: "malformed_json" }>;
/** The failure of a body that does not fit its schema; `field` is the path of the first issue ("items.0.id"). */
export type InvalidBody = Extract<HttpFailure, { kind: "invalid_body" }>;

/**
 * The request body parsed as JSON under readCappedText's byte cap: `body_too_large` (413) past the cap,
 * `malformed_json` (400) when it is not JSON (an empty body included), and with `schema`, `invalid_body`
 * (400) naming the path of the first issue as `field` when it does not fit. Each failure carries the fixed
 * message of its kind and is answered by httpErrorCatalog, so a Hono handler after guard() can throw it to
 * errorHandler. The parse or schema error is kept as the failure's cause, which never reaches a response.
 */
export async function readJson(
  request: Request,
  limit: number,
): Promise<Result<unknown, BodyTooLarge | MalformedJson>>;
export async function readJson<T>(
  request: Request,
  limit: number,
  schema: z.ZodType<T>,
): Promise<Result<T, BodyTooLarge | MalformedJson | InvalidBody>>;
export async function readJson<T>(
  request: Request,
  limit: number,
  schema?: z.ZodType<T>,
): Promise<Result<unknown, BodyTooLarge | MalformedJson | InvalidBody>> {
  const text = await readCappedText(request, limit);
  if (!text.ok) return text;
  let value: unknown;
  try {
    value = JSON.parse(text.value);
  } catch (e) {
    return err(HttpFailures.make("malformed_json", HTTP_MESSAGES.malformed_json, {}, e));
  }
  if (schema === undefined) return ok(value);
  const parsed = schema.safeParse(value);
  if (parsed.success) return ok(parsed.data);
  const field = issueField(parsed.error.issues[0]);
  return err(
    HttpFailures.make(
      "invalid_body",
      HTTP_MESSAGES.invalid_body,
      field === "" ? {} : { field },
      parsed.error,
    ),
  );
}

/**
 * The dotted path an issue names. An extra property on a strict object is reported at the object that holds
 * it, so its first unrecognized key is appended: every schema refusal then names the field it is about.
 */
function issueField(issue: z.core.$ZodIssue | undefined): string {
  if (issue === undefined) return "";
  const path = issue.path.map(String);
  if (issue.code === "unrecognized_keys" && issue.keys[0] !== undefined) path.push(issue.keys[0]);
  return path.join(".");
}
