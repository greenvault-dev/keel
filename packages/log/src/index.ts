// Platform-neutral root: the Logger seam every keel package accepts as `logger?: Logger`.
// It builds no logger: createJsonLogger is in ./json (no dependency), createLogger in ./pino (needs pino).
// Redaction lives in ./redact, the async context in ./context.

export const LEVELS = ["debug", "info", "warn", "error"] as const;
export type Level = (typeof LEVELS)[number];

/** Structured fields of one line. An error goes under `err`. */
export type Fields = Record<string, unknown>;

/**
 * One event per call: a short stable event name plus fields, never a formatted message.
 * Build one with `createJsonLogger` from `@keel-kit/log/json` (no dependency) or `createLogger` from
 * `@keel-kit/log/pino` (needs pino); this root has the type and `noopLogger` only.
 */
export interface Logger {
  debug(event: string, fields?: Fields): void;
  info(event: string, fields?: Fields): void;
  warn(event: string, fields?: Fields): void;
  /** Put the error under `fields.err`; the adapter serialises and redacts it. */
  error(event: string, fields?: Fields): void;
  /** A logger whose lines all carry `fields`. The parent is unchanged. */
  child(fields: Fields): Logger;
}

const noop = (): void => {};

/** The default of every `logger?: Logger`: writes nothing. */
export const noopLogger: Logger = Object.freeze({
  debug: noop,
  info: noop,
  warn: noop,
  error: noop,
  child: (): Logger => noopLogger,
});

/** Binds fields to every line logged inside fn, sync or async. Implemented by ./context (also exported from ./pino). */
export type RunWithContext = <T>(fields: Fields, fn: () => T) => T;
