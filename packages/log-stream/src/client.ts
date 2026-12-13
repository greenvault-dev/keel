// log-stream/client (neutral): transports, the follower and the LogFeed for a client fold.
export {
  createLogFeed,
  FOLLOW_PHASES,
  type Follower,
  type FollowOptions,
  type FollowPhase,
  follow,
  minCursor,
} from "./follow.ts";
export {
  type Connection,
  type ConnectionEnd,
  type LogTransport,
  sseTransport,
  wsTransport,
} from "./transport.ts";
