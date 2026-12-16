// Platform-neutral root: the log contract, the hub, the sink and the event-type registries.

export { formatCursor, isEpoch, parseCursor, randomEpoch } from "./cursor.ts";
export {
  createEventLog,
  type EventLog,
  type EventLogOptions,
  SUBSCRIBER_CLOSE_REASONS,
  type Subscriber,
  type SubscriberCloseReason,
  type Subscription,
} from "./hub.ts";
export { type IndexOptions, indexEntry, indexedLogStore, type ScopeState } from "./indexed.ts";
export {
  checkBodyText,
  checkFinite,
  checkName,
  checkPageLimits,
  checkProducer,
  checkScope,
  checkWhole,
  isDuplicateBatch,
  isStorableText,
  MAX_NAME_BYTES,
  nameProblem,
  takePage,
  unstorableTextAt,
} from "./page.ts";
export {
  checkWriteBody,
  checkWrites,
  type PlanInput,
  type PlannedWrites,
  type PrunedKey,
  planWrites,
} from "./plan.ts";
export {
  type Body,
  composeVersionOf,
  defineEventTypes,
  type EventTypeRegistry,
  type EventTypesOptions,
  isTombstone,
  logEventTypes,
  RESERVED_PREFIXES,
  type RegisteredTypes,
  type StoredBodyFailure,
  StoredBodyFailures,
  TOMBSTONE_TYPE,
  type TombstoneBody,
} from "./registry.ts";
export { createSink, type Sink, type SinkOp, type SinkOptions } from "./sink.ts";
export type {
  Change,
  Cursor,
  Entry,
  Frame,
  Head,
  LogReader,
  LogStore,
  LogWriter,
  Page,
  PageLimits,
  StoreConfig,
  TypedBody,
  Wakeups,
  Write,
  WriteOptions,
  WriteOutcome,
} from "./types.ts";
