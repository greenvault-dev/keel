// The contracts of base's seams. Every implementation, real or fake, runs the same cases; the fakes
// live in ./testing/<seam>.
import { type RunOptions, runContract, type TestApi } from "@keel-kit/contract-kit";
import { type ClockSubject, clockContract } from "./contracts/clock.ts";
import { type EventSourceSubject, eventSourceContract } from "./contracts/event-source.ts";
import { type FetchSubject, fetchContract } from "./contracts/fetch.ts";
import { idsContract, randomContract } from "./contracts/random.ts";
import { type RateLimiterSubject, rateLimiterContract } from "./contracts/rate-limiter.ts";
import { type WebSocketSubject, webSocketContract } from "./contracts/web-socket.ts";
import type { IdSource } from "./ids.ts";
import type { Random } from "./random.ts";

export { type ClockSubject, clockContract } from "./contracts/clock.ts";
export {
  type EventSourcePeer,
  type EventSourceSubject,
  eventSourceContract,
} from "./contracts/event-source.ts";
export { type FetchSubject, fetchContract } from "./contracts/fetch.ts";
export { idsContract, randomContract } from "./contracts/random.ts";
export { type RateLimiterSubject, rateLimiterContract } from "./contracts/rate-limiter.ts";
export {
  type WebSocketPeer,
  type WebSocketSubject,
  webSocketContract,
} from "./contracts/web-socket.ts";

type Make<S> = () => S | Promise<S>;

export const describeClockConformance = (
  make: Make<ClockSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(clockContract, make, api, o);
export const describeRandomConformance = (make: Make<Random>, api: TestApi, o?: RunOptions): void =>
  runContract(randomContract, make, api, o);
export const describeIdsConformance = (make: Make<IdSource>, api: TestApi, o?: RunOptions): void =>
  runContract(idsContract, make, api, o);
export const describeFetchConformance = (
  make: Make<FetchSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(fetchContract, make, api, o);
export const describeWebSocketConformance = (
  make: Make<WebSocketSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(webSocketContract, make, api, o);
export const describeEventSourceConformance = (
  make: Make<EventSourceSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(eventSourceContract, make, api, o);
export const describeRateLimiterConformance = (
  make: Make<RateLimiterSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(rateLimiterContract, make, api, o);
