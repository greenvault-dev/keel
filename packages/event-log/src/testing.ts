// The contracts of event-log's seams. Every implementation, real or fake, runs the same cases; the
// fakes live in ./testing/log-store and ./testing/log-feed.
import type { Json } from "@keel-kit/base";
import { type RunOptions, runContract, type TestApi } from "@keel-kit/contract-kit";
import { type LogFeedHarness, logFeedContract } from "./contracts/feed.ts";
import { type HubFactory, hubContract } from "./contracts/hub.ts";
import {
  type LogReaderFactory,
  type LogStoreFactory,
  logReaderContract,
  logStoreContract,
} from "./contracts/store.ts";

export { type LogFeedHarness, logFeedContract } from "./contracts/feed.ts";
export { type HubFactory, type HubSubject, hubContract } from "./contracts/hub.ts";
export {
  SEED_NAMES,
  SEED_SCENARIOS,
  type SeedEntry,
  type SeedName,
  type SeedScenario,
  type SeedStep,
} from "./contracts/scenarios.ts";
export {
  applyToStore,
  type LogReaderFactory,
  type LogReaderSubject,
  type LogStoreFactory,
  logReaderContract,
  logStoreContract,
} from "./contracts/store.ts";
export { contractEventTypes } from "./contracts/support.ts";

type Make<S> = () => S | Promise<S>;

export const describeLogReaderConformance = (
  make: Make<LogReaderFactory>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(logReaderContract, make, api, o);
export const describeLogStoreConformance = (
  make: Make<LogStoreFactory>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(logStoreContract, make, api, o);
export const describeHubConformance = (
  make: Make<HubFactory>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(hubContract, make, api, o);
export const describeLogFeedConformance = (
  make: Make<LogFeedHarness<Json>>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(logFeedContract, make, api, o);
