// Platform-neutral root: the Web Push contract. It must stay safe in a browser and a service worker, since
// the worker parses payloads with pushPayloadSchema: no Node module and no web-push here.

export {
  isVapidPrivateKey,
  isVapidPublicKey,
  isVapidSubject,
  type PushEnvShape,
  type PushEnvValues,
  pushEnv,
  type VapidSettings,
  vapidSettings,
} from "./env.ts";
export { type KeyFileSeam, type KeyPair } from "./key-file.ts";
export {
  PUSH_PAYLOAD_MAX_BYTES,
  type PushPayload,
  payloadProblem,
  pushPayloadSchema,
} from "./payload.ts";
export { type Presence, presenceReportSchema } from "./presence.ts";
export {
  checkHostSuffixes,
  DEFAULT_PUSH_SERVICE_SUFFIXES,
  MAX_ENDPOINT_LENGTH,
  type ParseSubscriptionOptions,
  type PushSubscriptionInput,
  parseSubscription,
  type SubscriptionFailure,
  SubscriptionFailures,
} from "./subscription.ts";
