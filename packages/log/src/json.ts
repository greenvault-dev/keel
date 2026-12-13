// Platform-neutral subpath: a Logger writing the same JSON line as ./pino, with no dependency at all,
// for an app without pino and for a browser or worker.

import { type Fields, LEVELS, type Level, type Logger } from "./index.ts";
import { isoTime, lineFields, loggerOver } from "./lines.ts";
import { createRedactor, type Redactor } from "./redact.ts";

/** Options of createJsonLogger: those of ./pino's createLogger, plus where context comes from. */
export interface JsonLoggerOptions {
  readonly service: string;
  readonly commit?: string;
  /** Lines below it are dropped; default "info". */
  readonly level?: Level;
  /** Without one, the credential shapes still apply. */
  readonly redact?: Redactor;
  /** Epoch milliseconds; base's Clock fits. Without one, the system clock. */
  readonly clock?: { now(): number };
  /** Receives each line, ending in "\n". Default: `console.log`, without the newline. */
  readonly destination?: { write(line: string): void };
  /**
   * The context fields of each line. Pass `logContext` from ./context (node) to see the fields bound by
   * `withLogContext`; without it a line carries no context.
   */
  readonly context?: () => Readonly<Fields>;
}

const NO_CONTEXT = (): Readonly<Fields> => ({});

const CONSOLE_DESTINATION = {
  write: (line: string): void => console.log(line.endsWith("\n") ? line.slice(0, -1) : line),
};

/**
 * A Logger writing one JSON line per event, the same line as ./pino's createLogger: `level` (as its
 * name), `time` (ISO), `service`, `commit` when given, then the context fields, the child bindings and
 * the call's fields, later ones winning, and `event` last. level, time, service, commit and event are
 * reserved: a field with one of those names is written as `field.<name>`. `err` is serialised whatever
 * was thrown, and everything passes through the Redactor. It imports nothing, so it runs wherever
 * `console` does.
 */
export function createJsonLogger(o: JsonLoggerOptions): Logger {
  const redact = o.redact ?? createRedactor();
  const context = o.context ?? NO_CONTEXT;
  const destination = o.destination ?? CONSOLE_DESTINATION;
  const threshold = LEVELS.indexOf(o.level ?? "info");
  if (threshold < 0) {
    throw new RangeError(
      `createJsonLogger: level must be one of ${LEVELS.join(", ")}, not ${String(o.level)}`,
    );
  }
  const head: Fields =
    o.commit === undefined ? { service: o.service } : { service: o.service, commit: o.commit };

  return loggerOver((level, event, fields) => {
    if (LEVELS.indexOf(level) < threshold) return;
    const line = {
      level,
      time: isoTime(o.clock),
      ...head,
      ...lineFields(redact, context(), fields),
      event: redact.text(event),
    };
    destination.write(`${JSON.stringify(line)}\n`);
  });
}
