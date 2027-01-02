// The root: rates, their comparison and what to expect of the next period. What is measured on a recorded
// conversation is ./conversation.
export {
  EXPECTED_MIN_PERIODS,
  type ExpectedRange,
  type ExpectedSpread,
  expectedCount,
  expectedValue,
  type NotEnoughHistory,
} from "./history.ts";
export {
  CHANGE_LIMIT,
  type Comparison,
  compareRates,
  type Difference,
  fisherExact,
  holm,
  type Interval,
  type Rate,
  type RateCell,
  rateDifference,
  rateInterval,
  rateTable,
  share,
} from "./rates.ts";
export { percentile, type Spread, shareWithin, spread } from "./values.ts";
