/// <reference types="node" />
// Node subpath: the Logger seam on pino, one JSON line per event, and request and job context kept in
// AsyncLocalStorage. pino is an optional peer; only this file imports it.

import { AsyncLocalStorage } from "node:async_hooks";
import { pino } from "pino";
import type { Fields, Level, Logger, RunWithContext } from "./index.ts";
import { lineFields, loggerOver } from "./lines.ts";
import { createRedactor, type Redactor } from "./redact.ts";

const store = new AsyncLocalStorage<Readonly<Fields>>();
const EMPTY: Readonly<Fields> = Object.freeze({});

/**
 * Runs fn with fields bound to every line logged inside it, across awaits. Nested calls merge, the
 * inner value winning. The request or job id goes here, once, at the edge.
 */
export const withLogContext: RunWithContext = (fields, fn) =>
  store.run(Object.freeze({ ...logContext(), ...fields }), fn);

/** The fields bound by the innermost withLogContext, or an empty object outside one. */
export function logContext(): Readonly<Fields> {
  return store.getStore() ?? EMPTY;
}

/**
 * A Logger writing one JSON line per event: `level` (as its name), `time` (ISO), `service`, `commit`
 * when given, `event`, then the context fields, the child bindings and the call's fields, later ones
 * winning. Those names are reserved: a field called level, time, service, commit or event is written
 * as `field.<name>` and never overrides the line's own. `err` is serialised whatever was thrown.
 * Everything passes through the Redactor; without one, the credential shapes still apply.
 * `time` is the ISO form of `clock.now()` (epoch milliseconds); without a clock it is the system clock.
 * A clock that throws or answers with anything but a number that makes a date falls back to the system clock for that
 * line. Lines below `level` (default "info") are dropped. The default destination is standard output.
 */
export function createLogger(o: {
  service: string;
  commit?: string;
  level?: Level;
  redact?: Redactor;
  clock?: { now(): number };
  destination?: { write(line: string): void };
}): Logger {
  const redact = o.redact ?? createRedactor();
  const base: Fields =
    o.commit === undefined ? { service: o.service } : { service: o.service, commit: o.commit };
  const options: pino.LoggerOptions = {
    level: o.level ?? "info",
    base,
    messageKey: "event",
    timestamp: o.clock === undefined ? pino.stdTimeFunctions.isoTime : timestampFrom(o.clock),
    formatters: { level: (label) => ({ level: label }) },
    // Errors are serialised and redacted before pino sees them; pino's own err serialiser stays out.
    serializers: { err: (v: unknown) => v },
  };
  const root = o.destination === undefined ? pino(options) : pino(options, o.destination);

  return loggerOver((level, event, fields) => {
    if (!root.isLevelEnabled(level)) return;
    root[level](lineFields(redact, logContext(), fields), redact.text(event));
  });
}

/** pino's `timestamp` option over a clock: `,"time":"<ISO>"`, the system clock when the clock misbehaves. */
function timestampFrom(clock: { now(): number }): () => string {
  return () => {
    // Only a number counts: a Date or a date string would also make a valid time, of a clock that is not one.
    let ms: unknown;
    try {
      ms = clock.now();
    } catch {
      ms = undefined;
    }
    const date = new Date(typeof ms === "number" ? ms : Number.NaN);
    return `,"time":"${(Number.isNaN(date.getTime()) ? new Date() : date).toISOString()}"`;
  };
}
