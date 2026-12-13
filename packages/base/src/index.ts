// Platform-neutral root: the injected primitives. Only the system implementations here read the
// platform's clock, timers, random source and WebSocket.

export { type BackoffPolicy, backoffDelay, checkBackoffPolicy } from "./backoff.ts";
export { decodeBase64url, encodeBase64url } from "./base64url.ts";
export {
  type Cancel,
  type Clock,
  type EveryOptions,
  every,
  type SystemClock,
  systemClock,
} from "./clock.ts";
export { errorCode } from "./error-code.ts";
export { type IdSource, systemIds } from "./ids.ts";
export { type Json, type JsonObject, jsonEqual, stableStringify } from "./json.ts";
export { createKeyedLane, type KeyedLane } from "./lane.ts";
export {
  createLimiter,
  type Limiter,
  type LimiterFailure,
  LimiterFailures,
  type LimiterOptions,
} from "./limiter.ts";
export { escapeAttribute } from "./markup.ts";
export { isPlainName, isSafeRelativePath } from "./names.ts";
export { type Random, randomInt, randomToken, systemRandom } from "./random.ts";
export {
  type LimitRule,
  type LimitTicket,
  type MemoryRateLimiterOptions,
  memoryRateLimiter,
  type RateLimiter,
  type RateLimiterFailure,
  RateLimiterFailures,
  type WaitForSlotOptions,
  WHEN_FULL,
  type WhenFull,
  waitForSlot,
} from "./rate-limiter.ts";
export { type RetryDecision, type RetryOptions, retry } from "./retry.ts";
export {
  type EventSourceFactory,
  type EventSourceLike,
  type FetchLike,
  type SocketCloseEvent,
  type SocketMessageEvent,
  type SourceMessageEvent,
  type WebSocketEvents,
  type WebSocketFactory,
  type WebSocketLike,
  WS_STATE,
} from "./seams.ts";
export {
  type AbortedFailure,
  sleep,
  type TimeoutFailure,
  TimeoutFailures,
  type WaitOptions,
  withTimeout,
} from "./timeout.ts";
export { systemWebSocket } from "./web-socket.ts";
