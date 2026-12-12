// The Formatter for tests: createFormatter, the only implementation, over a clock that never moves.
import { fakeClock } from "@keel-kit/base/testing/clock";
import { createFormatter, type Formatter, type FormatterOptions } from "../formatter.ts";

/** `createFormatter(locale)` whose clock reads `nowMs` for ever. */
export function fixedFormatter(locale: string, nowMs: number, o?: FormatterOptions): Formatter {
  return createFormatter(locale, fakeClock({ now: nowMs }), o);
}
