// Arrival order for waiters: one empty ticket file per waiter in `<path>.queue`, named by arrival time. Only
// the oldest live ticket may try the lock. The lock itself stays the mkdir: a wrong order never breaks it.
import {
  mkdirSync,
  readdirSync,
  rmdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { type Clock, errorCode, type Random, randomToken } from "@keel-kit/base";

/** A waiter's place. Every method is synchronous; only file-system errors other than a lost race throw. */
export interface Ticket {
  /** Marks this waiter as alive and tells whether nobody who arrived earlier still waits. */
  first(): boolean;
  /** Gives the place up. Idempotent; never throws. */
  leave(): void;
}

const TICKET_BYTES = 8;
const TIME_DIGITS = 15;
const COUNT_DIGITS = 9;
// A leaving waiter may remove the emptied folder between our mkdir and our write.
const TRIES = 10;
// Orders tickets one process takes within a millisecond.
let count = 0;

/**
 * Takes a place in the queue of the lock at `path`. A ticket not marked alive for `staleAfterMs` belongs to a
 * dead or stopped waiter and is dropped; a waiter that resumes gets its old place back.
 */
export function takeTicket(o: {
  readonly path: string;
  readonly staleAfterMs: number;
  readonly clock: Clock;
  readonly random: Random;
}): Ticket {
  const dir = `${o.path}.queue`;
  const name = [
    String(Math.trunc(o.clock.now())).padStart(TIME_DIGITS, "0"),
    String(count++).padStart(COUNT_DIGITS, "0"),
    randomToken(o.random, TICKET_BYTES),
  ].join("-");
  const file = join(dir, name);

  const mark = (): void => {
    const now = o.clock.now() / 1000;
    for (let i = 1; ; i++) {
      try {
        mkdirSync(dirname(o.path), { recursive: true, mode: 0o700 });
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        writeFileSync(file, "", { mode: 0o600 });
        utimesSync(file, now, now);
        return;
      } catch (e) {
        if (errorCode(e) !== "ENOENT" || i === TRIES) throw e;
      }
    }
  };

  const waiting = (other: string): boolean => {
    try {
      // A mark from the future is from before a clock was set back: only a live waiter marks again.
      const age = Math.abs(o.clock.now() - statSync(join(dir, other)).mtimeMs);
      if (age <= o.staleAfterMs) return true;
      rmSync(join(dir, other), { force: true });
    } catch (e) {
      if (errorCode(e) !== "ENOENT") throw e;
    }
    return false;
  };

  mark();
  return {
    first() {
      mark();
      return !readdirSync(dir).some((other) => other < name && waiting(other));
    },
    leave() {
      try {
        rmSync(file, { force: true });
        rmdirSync(dir);
      } catch {
        // Others still wait, or the folder is already gone.
      }
    },
  };
}
