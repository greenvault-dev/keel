// Subscription parsing limited to known push services. The same endpoint check runs again before every
// send, so a row read back from a store is never sent to unvetted.

import { isLoopbackHost } from "@keel-kit/http-guard";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  ok,
  type Result,
} from "@keel-kit/result";
import { InvariantError } from "@keel-kit/result/invariant";
import { z } from "zod";
import { decodeBase64url } from "./base64url.ts";
import { hasControlChar } from "./text.ts";

/** A browser subscription, flattened: the endpoint and its two keys, base64url. */
export interface PushSubscriptionInput {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export const SubscriptionFailures: Failures<{
  invalid_subscription: {};
  invalid_endpoint: {};
  unknown_push_service: {};
  invalid_keys: {};
}> = defineFailures({
  invalid_subscription: z.object({}),
  invalid_endpoint: z.object({}),
  unknown_push_service: z.object({}),
  invalid_keys: z.object({}),
});
export type SubscriptionFailure = FailureOf<typeof SubscriptionFailures>;

/**
 * The host suffixes of the browsers' push services: FCM (Chrome, Chromium-based browsers), Mozilla
 * autopush (Firefox), Apple (Safari and installed web apps on iOS) and WNS (Edge on Windows). A host
 * matches when it equals a suffix or ends with a dot and the suffix.
 */
export const DEFAULT_PUSH_SERVICE_SUFFIXES: readonly string[] = Object.freeze([
  "fcm.googleapis.com",
  "push.services.mozilla.com",
  "push.apple.com",
  "notify.windows.com",
]);

/** The longest endpoint accepted, in characters. An estimate: WNS channel URIs are the longest seen. */
export const MAX_ENDPOINT_LENGTH = 2048;

const P256_POINT_BYTES = 65;
const AUTH_BYTES = 16;
// The longest text of each key, padded: 65 bytes are 87 base64url characters (88 with `=`), 16 bytes 22 (24).
// Longer text is refused before it is decoded.
const P256DH_MAX_CHARS = 88;
const AUTH_MAX_CHARS = 24;

export interface ParseSubscriptionOptions {
  /** More host suffixes to accept, for a self-hosted push service. */
  extraHostSuffixes?: readonly string[];
  /**
   * Also accept a loopback host (localhost, 127.0.0.0/8, ::1) on any port, over https. Plain http is
   * refused: web-push sends over https only, so an http endpoint could never take a push.
   */
  allowLocal?: boolean;
}

/**
 * Parses what a browser posts: `PushSubscription.toJSON()` (`{ endpoint, expirationTime, keys: { p256dh,
 * auth } }`) or the flat form. The endpoint must be https on port 443, its host under a known suffix (plus
 * extras), with no IP literal, userinfo or fragment; p256dh must be an uncompressed P-256 point (65
 * bytes) and auth 16 bytes. Only `allowLocal` admits a loopback host, over https. The endpoint comes back
 * normalised. A malformed extra suffix is a bug and throws.
 */
export function parseSubscription(
  v: unknown,
  o?: ParseSubscriptionOptions,
): Result<PushSubscriptionInput, SubscriptionFailure> {
  if (typeof v !== "object" || v === null || Array.isArray(v))
    return fail("invalid_subscription", "a subscription is an object");
  const endpoint: unknown = Reflect.get(v, "endpoint");
  if (typeof endpoint !== "string") return fail("invalid_subscription", "the endpoint is missing");
  const keys: unknown = Reflect.get(v, "keys");
  const holder = typeof keys === "object" && keys !== null ? keys : v;
  const p256dh: unknown = Reflect.get(holder, "p256dh");
  const auth: unknown = Reflect.get(holder, "auth");
  const checked = checkEndpoint(endpoint, o);
  if (!checked.ok) return checked;
  if (typeof p256dh !== "string" || typeof auth !== "string")
    return fail("invalid_keys", "p256dh and auth are required");
  if (p256dh.length > P256DH_MAX_CHARS || auth.length > AUTH_MAX_CHARS)
    return fail("invalid_keys", "p256dh or auth is too long");
  const point = decodeBase64url(p256dh);
  if (point?.length !== P256_POINT_BYTES || point[0] !== 4)
    return fail("invalid_keys", "p256dh is not an uncompressed P-256 point");
  if (decodeBase64url(auth)?.length !== AUTH_BYTES)
    return fail("invalid_keys", "auth is not 16 bytes");
  return ok({ endpoint: checked.value, p256dh, auth });
}

/** The endpoint check of parseSubscription alone. Returns the normalised endpoint. */
export function checkEndpoint(
  endpoint: string,
  o?: ParseSubscriptionOptions,
): Result<string, SubscriptionFailure> {
  // The URL parser drops tabs and line breaks inside a URL and trims spaces, so they are refused first.
  if (endpoint.length > MAX_ENDPOINT_LENGTH || /\s/.test(endpoint) || hasControlChar(endpoint))
    return fail("invalid_endpoint", "the endpoint is too long or holds whitespace");
  if (endpoint.includes("#")) return fail("invalid_endpoint", "the endpoint has a fragment");
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return fail("invalid_endpoint", "the endpoint is not a URL");
  }
  if (url.username !== "" || url.password !== "")
    return fail("invalid_endpoint", "the endpoint carries userinfo");
  const host = url.hostname;
  if (url.protocol !== "https:") return fail("invalid_endpoint", "the endpoint is not https");
  if (o?.allowLocal === true && isLoopbackHost(host)) return ok(url.href);
  // The parser drops the default port, so any port left is not 443.
  if (url.port !== "") return fail("invalid_endpoint", "the endpoint is not on port 443");
  if (isIpLiteral(host)) return fail("invalid_endpoint", "the endpoint host is an IP literal");
  if (host.endsWith(".")) return fail("invalid_endpoint", "the endpoint host ends with a dot");
  const suffixes = [
    ...DEFAULT_PUSH_SERVICE_SUFFIXES,
    ...checkHostSuffixes(o?.extraHostSuffixes ?? []),
  ];
  if (!suffixes.some((s) => host === s || host.endsWith(`.${s}`)))
    return fail("unknown_push_service", "the endpoint host is not a known push service");
  return ok(url.href);
}

/** The endpoint's host, for logs: the path of an endpoint is its capability and is never logged. */
export function endpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).hostname;
  } catch {
    return "[invalid]";
  }
}

// KEPT COPY: http-guard's ip.ts owns IP text parsing (parseAddress) but does not export it; this is the one
// place push decides what an IP literal is, kept until http-guard exports one. It is sound only after
// new URL(): the URL parser turns every IPv4 form (decimal, hex, octal, shortened) into dotted decimal and
// keeps IPv6 in brackets, so these two shapes cover every IP literal.
function isIpLiteral(host: string): boolean {
  return host.startsWith("[") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);
}

/**
 * Extra host suffixes, normalised: trimmed, lower case, a leading dot dropped. A suffix that is empty, ends
 * with a dot, has no dot or holds anything but letters, digits, dots and dashes is a bug and throws. A
 * transport runs this once at construction, so a bad suffix fails at boot, not at the first send.
 */
export function checkHostSuffixes(extra: readonly string[]): string[] {
  return extra.map((s) => {
    const t = s.trim().toLowerCase().replace(/^\./, "");
    if (t === "" || t.endsWith(".") || !t.includes(".") || /[^a-z0-9.-]/.test(t))
      throw new InvariantError(`push: "${s}" is not a host suffix`);
    return t;
  });
}

function fail(
  kind: SubscriptionFailure["kind"],
  message: string,
): Result<never, SubscriptionFailure> {
  return err(SubscriptionFailures.make(kind, message));
}
