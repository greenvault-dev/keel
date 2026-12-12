// The envelope: the one JSON form a drive verb answers with, besides result/http's ErrorBody.
import type { Json } from "@keel-kit/base";
import { createRedactor, type Redactor } from "@keel-kit/log/redact";
import type { Result } from "@keel-kit/result";
import { invariant } from "@keel-kit/result/invariant";
import { z } from "zod";
import { ARTIFACT_VERBS, type Artifact, artifactSchema } from "./driver.ts";
import {
  type DriveFailure,
  DriveFailures,
  type DriveWireFailure,
  exitOfFailure,
} from "./failures.ts";
import { EXIT, type ExitCode } from "./model.ts";

/**
 * One verb's answer. `ok` is true exactly when `error` is absent. Data, messages, hints and details are
 * redacted; artifacts carry paths inside scratch.
 */
export interface Envelope {
  readonly ok: boolean;
  readonly verb: string;
  readonly session?: string;
  readonly data?: Json;
  readonly artifacts?: readonly Artifact[];
  readonly error?: DriveWireFailure;
}

const jsonSchema: z.ZodType<Json> = z.json();

export const envelopeSchema: z.ZodType<Envelope> = z
  .object({
    ok: z.boolean(),
    verb: z.string().min(1),
    session: z.string().min(1).exactOptional(),
    data: jsonSchema.exactOptional(),
    artifacts: z.array(artifactSchema).exactOptional(),
    error: DriveFailures.schema.exactOptional(),
  })
  .superRefine((e, ctx) => {
    if (e.ok === (e.error !== undefined)) {
      ctx.addIssue({
        code: "custom",
        message: e.ok ? "an ok envelope carries no error" : "a failed envelope carries an error",
        path: ["error"],
      });
    }
  });

export interface EnvelopeOptions {
  readonly session?: string;
  /** Artifacts written along the way, reported after the result's own. */
  readonly artifacts?: readonly Artifact[];
  /** Exact secret values to remove as well; the credential shapes apply without one. */
  readonly redactor?: Redactor;
}

/** The JSON form of a value after redaction; the redactor gives every value one JSON-safe form. */
function toJson(v: unknown, r: Redactor): Json {
  const parsed = jsonSchema.safeParse(r.value(v));
  invariant(parsed.success, "a redacted value is always JSON");
  return parsed.data;
}

/**
 * Wraps a verb's result. The Artifact a `shot` or `trace` returns is reported under `artifacts`; every other
 * value goes under `data`, whatever its shape, so an `eval` result shaped like an artifact stays data. A
 * failure goes under `error`, in its wire form (never the cause). Data and failures pass the redactor.
 */
export function toEnvelope(
  verb: string,
  r: Result<unknown, DriveFailure>,
  o?: EnvelopeOptions,
): Envelope {
  const redactor = o?.redactor ?? createRedactor();
  const head = { verb, ...(o?.session === undefined ? {} : { session: o.session }) };
  const extra = o?.artifacts ?? [];
  if (!r.ok) {
    const wire = DriveFailures.schema.safeParse(redactor.value(DriveFailures.toWire(r.error)));
    invariant(
      wire.success,
      `failure ${r.error.kind} does not match its schema: a hint is required`,
    );
    return {
      ok: false,
      ...head,
      ...(extra.length > 0 ? { artifacts: extra } : {}),
      error: wire.data,
    };
  }
  if (ARTIFACT_VERBS.some((v) => v === verb)) {
    const artifact = artifactSchema.safeParse(r.value);
    if (artifact.success) return { ok: true, ...head, artifacts: [artifact.data, ...extra] };
  }
  return {
    ok: true,
    ...head,
    ...(r.value === undefined ? {} : { data: toJson(r.value, redactor) }),
    ...(extra.length > 0 ? { artifacts: extra } : {}),
  };
}

/** The process exit code an envelope stands for: 0 when ok, else its failure's code (owner states 10). */
export function exitOfEnvelope(e: Envelope): ExitCode {
  return e.error === undefined ? EXIT.ok : exitOfFailure(e.error);
}
