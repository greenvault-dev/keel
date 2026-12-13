// Platform-neutral root: request guards on Request and Headers. Hono middleware lives in ./hono, the
// node:http conversions in ./node.

export {
  type BadCidr,
  clientAddress,
  parseTrustedProxies,
  rateKey,
  type TrustedProxies,
  type TrustedProxyFailure,
  TrustedProxyFailures,
} from "./address.ts";
export {
  type BodyTooLarge,
  DEFAULT_BODY_LIMIT_BYTES,
  type InvalidBody,
  type MalformedJson,
  readCappedText,
  readJson,
} from "./body.ts";
export {
  defineErrorCatalog,
  type ErrorCatalog,
  type FailureSet,
  HTTP_MESSAGES,
  HTTP_STATUS,
  type HttpFailure,
  type HttpFailureKind,
  HttpFailures,
  httpErrorCatalog,
  httpFailure,
  REQUEST_ID_BYTES,
  REQUEST_ID_HEADER,
  requestIdFor,
} from "./errors.ts";
export { isIpLiteral, isLoopbackHost, type LoopbackOptions } from "./ip.ts";
export {
  allowLoopbackOrigins,
  type CheckOriginOptions,
  checkEmbed,
  checkHost,
  checkOrigin,
  type EmbedFailure,
  EmbedFailures,
  type EmbedPolicy,
  isJsonContentType,
  isSafeMethod,
  type LoopbackFailure,
  LoopbackFailures,
  LoopbackOriginAllowance,
  NOT_ARMED_REASONS,
  type NotArmed,
  type NotArmedReason,
  ORIGIN_PASSES,
  type OriginExpectation,
  type OriginFailure,
  OriginFailures,
  type OriginNotAllowed,
  type OriginPass,
  SAFE_METHODS,
  type SafeMethod,
  varyOrigin,
} from "./origin.ts";
