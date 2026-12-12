// Platform-neutral root: due-slot computation, the cron-slot ticker, and the leased-run runner behind
// the LeaseStore seam. Time and randomness come in through the options.

export {
  type CleanupContext,
  type JobContext,
  LEASE_OUTCOMES,
  type Leased,
  type LeaseOutcome,
  type LeaseStore,
} from "./leases.ts";
export {
  type HandleResult,
  type LeaseRunner,
  type RunLeasesOptions,
  runLeases,
} from "./runner.ts";
export {
  type DueSlot,
  type DueSlots,
  dueSlots,
  type InvalidSchedule,
  type Schedule,
} from "./slots.ts";
export { startTicker, type Ticker, type TickerOptions } from "./ticker.ts";
