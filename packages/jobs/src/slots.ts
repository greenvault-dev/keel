// Pure due-slot computation: which schedules owe a slot now, and which stored schedules cannot run.
import {
  type CronFailure,
  CronFailures,
  isTimeZone,
  latestSlot,
  parseCron,
  slotKey,
} from "@keel-kit/cron";
import { invariant } from "@keel-kit/result/invariant";

/** A stored schedule. `enabledAt` (epoch ms) is when it was switched on; no earlier slot fires. */
export interface Schedule {
  name: string;
  cron: string;
  zone: string;
  enabledAt: number;
}

/** A slot that is due. Firing must be idempotent on `key`, for example a row with a unique key. */
export interface DueSlot {
  name: string;
  slot: number;
  key: string;
}

/** A schedule that cannot run: its cron expression or its zone is refused. */
export interface InvalidSchedule {
  name: string;
  failure: CronFailure;
}

/** What one pass owes: the due slots, and the schedules reported instead of thrown. */
export interface DueSlots {
  due: DueSlot[];
  invalid: InvalidSchedule[];
}

/**
 * The latest slot of each schedule within `[nowMs - lookbackMs, nowMs]`, skipping a slot before the
 * schedule's `enabledAt`. A schedule whose cron does not parse, or whose zone is not an IANA zone, is
 * listed under `invalid` and the others still run. A non-finite `nowMs` or a negative lookback is a bug.
 */
export function dueSlots(
  s: readonly Schedule[],
  nowMs: number,
  o: { lookbackMs: number },
): DueSlots {
  // Checked here, not left to cron: an empty list or one of only invalid schedules never reaches it.
  invariant(Number.isFinite(nowMs), "nowMs is a finite number");
  invariant(
    Number.isFinite(o.lookbackMs) && o.lookbackMs >= 0,
    "lookbackMs is a finite number >= 0",
  );
  const due: DueSlot[] = [];
  const invalid: InvalidSchedule[] = [];
  for (const schedule of s) {
    const parsed = parseCron(schedule.cron);
    if (!parsed.ok) {
      invalid.push({ name: schedule.name, failure: parsed.error });
      continue;
    }
    if (!isTimeZone(schedule.zone)) {
      invalid.push({
        name: schedule.name,
        failure: CronFailures.make(
          "bad_zone",
          `unknown time zone ${JSON.stringify(schedule.zone)}`,
        ),
      });
      continue;
    }
    const slot = latestSlot(parsed.value, nowMs, { lookbackMs: o.lookbackMs, zone: schedule.zone });
    if (slot === null || slot < schedule.enabledAt) continue;
    due.push({ name: schedule.name, slot, key: slotKey(schedule.name, slot) });
  }
  return { due, invalid };
}
