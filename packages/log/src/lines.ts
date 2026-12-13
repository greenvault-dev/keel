// Internal, not exported from the package: what the pino adapter and the fake share, so the two
// cannot drift in how bindings merge, which names are reserved or how a line is redacted.

import type { Fields, Level, Logger } from "./index.ts";
import { type Redactor, serializeError, UNREADABLE } from "./redact.ts";

/**
 * Names the line itself owns. A context field, binding or call field with one of these names is kept
 * under `field.<name>` instead, so it can never change a line's level, time, service, commit or event.
 */
export const RESERVED = ["level", "time", "service", "commit", "event"] as const;
const RESERVED_SET: ReadonlySet<string> = new Set(RESERVED);
const RENAMED_PREFIX = "field.";

/**
 * A Logger whose every call reaches `write` with the child bindings merged under the call's fields.
 * A child copies its bindings, so neither the parent nor the caller's object changes.
 */
export function loggerOver(
  write: (level: Level, event: string, fields: Fields) => void,
  bindings: Fields = {},
): Logger {
  const merge = (fields: Fields | undefined): Fields => copyFields({}, [bindings, fields]);
  return {
    debug: (event, fields) => write("debug", event, merge(fields)),
    info: (event, fields) => write("info", event, merge(fields)),
    warn: (event, fields) => write("warn", event, merge(fields)),
    error: (event, fields) => write("error", event, merge(fields)),
    child: (fields) => loggerOver(write, merge(fields)),
  };
}

/**
 * Copies the own enumerable fields of each source into `target`, later sources winning, with
 * `rename` applied to each name. A value whose read throws (a throwing getter, a hostile proxy) is
 * copied as "[unreadable]"; a source whose keys cannot be listed adds nothing. It never throws.
 */
function copyFields(
  target: Fields,
  sources: ReadonlyArray<Readonly<Fields> | undefined>,
  rename: (key: string) => string = (key) => key,
): Fields {
  for (const source of sources) {
    if (typeof source !== "object" || source === null) continue;
    let keys: string[];
    try {
      keys = Object.keys(source);
    } catch {
      continue;
    }
    for (const key of keys) {
      let value: unknown;
      try {
        value = Reflect.get(source, key);
      } catch {
        value = UNREADABLE;
      }
      Object.defineProperty(target, rename(key), {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return target;
}

function isFields(v: unknown): v is Fields {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * The fields of one line: context first, then the bindings and call fields, later ones winning;
 * reserved names moved under `field.<name>`; `err`, whatever was thrown, as serializeError's form;
 * everything redacted.
 */
export function lineFields(redact: Redactor, context: Readonly<Fields>, fields: Fields): Fields {
  const merged = copyFields({}, [context, fields], (key) =>
    RESERVED_SET.has(key) ? `${RENAMED_PREFIX}${key}` : key,
  );
  const { err, ...rest } = merged;
  const out = redact.value(rest);
  const line: Fields = isFields(out) ? out : {};
  if (err !== undefined) line["err"] = serializeError(err, redact);
  return line;
}

/**
 * The ISO time of one line: `clock.now()` (epoch milliseconds), or the system clock without a clock.
 * Only a number counts: a Date or a date string would also make a valid time, of a clock that is not
 * one. A clock that throws or answers with anything else gives the system time. It never throws.
 */
export function isoTime(clock?: { now(): number }): string {
  let ms: unknown;
  try {
    ms = clock?.now();
  } catch {
    ms = undefined;
  }
  const date = new Date(typeof ms === "number" ? ms : Number.NaN);
  return (Number.isNaN(date.getTime()) ? new Date() : date).toISOString();
}
