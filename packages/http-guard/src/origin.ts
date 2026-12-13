// Cross-site request refusal, the embed allowlist, the host pin and the JSON content type: pure checks on a
// Request. Hosts are compared, not origins, where a TLS-terminating proxy changes the scheme in between.
import type { RuntimeMode } from "@keel-kit/env";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  ok,
  type Result,
} from "@keel-kit/result";
import { z } from "zod";
import { isLoopbackHost } from "./ip.ts";

// ---- failure sets ----------------------------------------------------------------------------------------

export const NOT_ARMED_REASONS = ["production", "non_loopback_bind"] as const;
export type NotArmedReason = (typeof NOT_ARMED_REASONS)[number];

export const LoopbackFailures: Failures<{ not_armed: { reason: NotArmedReason } }> = defineFailures(
  {
    not_armed: z.object({ reason: z.enum(NOT_ARMED_REASONS) }),
  },
);
export type LoopbackFailure = FailureOf<typeof LoopbackFailures>;
/** The design's name for the failure of allowLoopbackOrigins. */
export type NotArmed = LoopbackFailure;

export const OriginFailures: Failures<{ same_site: {}; cross_site: {} }> = defineFailures({
  same_site: z.object({}),
  cross_site: z.object({}),
});
export type OriginFailure = FailureOf<typeof OriginFailures>;

export const EmbedFailures: Failures<{ origin_not_allowed: {} }> = defineFailures({
  origin_not_allowed: z.object({}),
});
export type EmbedFailure = FailureOf<typeof EmbedFailures>;
/** The design's name for the failure of checkEmbed. */
export type OriginNotAllowed = EmbedFailure;

// ---- the loopback allowance ------------------------------------------------------------------------------

// Written once, by the class's static block, so that only this module can make an allowance.
let mint: () => LoopbackOriginAllowance = () => {
  throw new Error("unreachable: the static block sets mint");
};
let armed: (v: unknown) => boolean = () => false;

/**
 * Proof that loopback origins on any port may pass checkOrigin. Only allowLoopbackOrigins makes one, and only
 * outside production on a loopback bind.
 */
export class LoopbackOriginAllowance {
  // oxlint-disable-next-line eslint/no-unused-private-class-members -- the brand: read by the `#armed in v` check
  readonly #armed = true;
  private constructor() {}
  static {
    mint = () => new LoopbackOriginAllowance();
    armed = (v) => typeof v === "object" && v !== null && #armed in v;
  }
}

/** Arms the loopback allowance for a development or test server bound to loopback; refuses otherwise. */
export function allowLoopbackOrigins(o: {
  mode: RuntimeMode;
  bindHost: string;
}): Result<LoopbackOriginAllowance, LoopbackFailure> {
  if (o.mode === "production")
    return err(
      LoopbackFailures.make("not_armed", "loopback origins are never allowed in production", {
        reason: "production",
      }),
    );
  if (!isLoopbackHost(o.bindHost))
    return err(
      LoopbackFailures.make(
        "not_armed",
        `loopback origins need a loopback bind, not ${JSON.stringify(o.bindHost)}`,
        { reason: "non_loopback_bind" },
      ),
    );
  return ok(mint());
}

// ---- hosts -----------------------------------------------------------------------------------------------

/** host[:port] lowercased, with :80 and :443 dropped, so http behind TLS termination matches https. */
function hostKey(host: string): string {
  return host.toLowerCase().replace(/:(?:80|443)$/, "");
}

function urlOf(text: string | null): URL | undefined {
  if (text === null || text === "" || text === "null") return undefined;
  try {
    return new URL(text);
  } catch {
    return undefined;
  }
}

/** The host the request itself addresses (its URL, which servers build from the Host header). */
function requestHost(req: Request): string {
  return hostKey(new URL(req.url).host);
}

/**
 * Whether the request's host is one of `allowedHosts` ("host" or "host:port"), case-insensitively and with
 * :80 and :443 ignored. A trailing dot is a different host and is refused unless listed. Pins a server against
 * DNS rebinding.
 */
export function checkHost(req: Request, allowedHosts: readonly string[]): boolean {
  const host = requestHost(req);
  return allowedHosts.some((h) => hostKey(h) === host);
}

// ---- checkOrigin -----------------------------------------------------------------------------------------

export const SAFE_METHODS = ["GET", "HEAD", "OPTIONS"] as const;
export type SafeMethod = (typeof SAFE_METHODS)[number];

export function isSafeMethod(method: string): boolean {
  return (SAFE_METHODS as readonly string[]).includes(method.toUpperCase());
}

/** What the request's origin is compared with: its own host, or its own host when that host is listed. */
export type OriginExpectation =
  | { readonly kind: "request-host" }
  | { readonly kind: "hosts"; readonly hosts: readonly string[] };

export const ORIGIN_PASSES = ["safe_method", "same_origin", "no_ambient_credential"] as const;
export type OriginPass = (typeof ORIGIN_PASSES)[number];

export interface CheckOriginOptions {
  readonly expect: OriginExpectation;
  /** Whether the request carries a credential the browser adds on its own (a cookie); auth answers it. */
  readonly ambientCredential: boolean;
  readonly loopback?: LoopbackOriginAllowance;
}

/**
 * Refuses an unsafe-method request that carries an ambient credential unless it comes from the request's own
 * origin. In order: a safe method passes; no ambient credential passes; with an armed allowance, a loopback
 * Origin on any port passes (as same_origin); Sec-Fetch-Site same-origin passes, same-site is same_site and
 * cross-site is cross_site. Without that header (or with "none") the Origin, else the Referer, must name the
 * request's own host; a mismatch, "null" or neither header is cross_site. Under `hosts`, the request's host
 * must also be listed, so one listed host cannot ride into another.
 */
export function checkOrigin(
  req: Request,
  o: CheckOriginOptions,
): Result<OriginPass, OriginFailure> {
  if (isSafeMethod(req.method)) return ok("safe_method");
  if (!o.ambientCredential) return ok("no_ambient_credential");
  const h = req.headers;
  const origin = urlOf(h.get("origin"));
  if (o.loopback !== undefined && armed(o.loopback) && origin !== undefined) {
    if (isLoopbackHost(origin.hostname)) return ok("same_origin");
  }
  const own = requestHost(req);
  const listed = o.expect.kind === "request-host" || o.expect.hosts.some((x) => hostKey(x) === own);
  const crossSite = err(OriginFailures.make("cross_site", "the request comes from another site"));
  if (!listed) return crossSite;
  switch (h.get("sec-fetch-site")?.trim().toLowerCase()) {
    case "same-origin":
      return ok("same_origin");
    case "same-site":
      return err(OriginFailures.make("same_site", "the request comes from a sibling origin"));
    case "cross-site":
      return crossSite;
    default:
      break;
  }
  const source = origin ?? (h.has("origin") ? undefined : urlOf(h.get("referer")));
  if (source === undefined) return crossSite;
  return hostKey(source.host) === own ? ok("same_origin") : crossSite;
}

// ---- checkEmbed ------------------------------------------------------------------------------------------

export interface EmbedPolicy {
  /** Exact origins ("https://site.example") that may embed; compared in URL-normalised form. */
  readonly allowedOrigins: readonly string[];
  /** Whether a request without an Origin header passes (a same-origin GET sends none). */
  readonly allowNoOrigin: boolean;
  /** Whether a request whose Origin names the request's own host passes. */
  readonly allowSameOrigin: boolean;
}

function originKey(text: string): string | undefined {
  const u = urlOf(text);
  return u === undefined || u.origin === "null" ? undefined : u.origin;
}

const refuse = (why: string): Result<Headers, EmbedFailure> =>
  err(EmbedFailures.make("origin_not_allowed", why));

/** Adds Origin to the Vary header once. */
export function varyOrigin(headers: Headers): void {
  const vary = headers.get("vary");
  if (vary === null) headers.set("vary", "Origin");
  else if (!vary.split(",").some((v) => ["origin", "*"].includes(v.trim().toLowerCase())))
    headers.set("vary", `${vary}, Origin`);
}

/**
 * The server-side allowlist of one embed. The returned headers always carry Vary: Origin, and
 * Access-Control-Allow-Origin only for a listed origin; never Access-Control-Allow-Credentials. An unlisted
 * origin, Origin "null", a missing Origin without allowNoOrigin, and the request's own origin without
 * allowSameOrigin are origin_not_allowed; the caller sets Vary: Origin on that refusal too (varyOrigin).
 */
export function checkEmbed(req: Request, o: EmbedPolicy): Result<Headers, EmbedFailure> {
  const headers = new Headers();
  varyOrigin(headers);
  const raw = req.headers.get("origin");
  if (raw === null)
    return o.allowNoOrigin ? ok(headers) : refuse("an embed request needs an Origin");
  const origin = originKey(raw);
  if (origin === undefined) return refuse("the Origin is not a usable origin");
  if (o.allowedOrigins.some((a) => originKey(a) === origin)) {
    headers.set("access-control-allow-origin", origin);
    return ok(headers);
  }
  if (o.allowSameOrigin && hostKey(new URL(origin).host) === requestHost(req)) return ok(headers);
  return refuse("the origin may not embed this");
}

// ---- content type ----------------------------------------------------------------------------------------

const JSON_TYPE = /^application\/(?:[a-z0-9.+-]+\+)?json\s*(?:;|$)/i;

/** Whether Content-Type is application/json or an application/*+json type, parameters allowed. */
export function isJsonContentType(h: Headers): boolean {
  return JSON_TYPE.test(h.get("content-type")?.trim() ?? "");
}
