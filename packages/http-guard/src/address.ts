// Who the client is: the socket peer, or, behind proxies the app lists by CIDR, the first hop of
// X-Forwarded-For that no trusted proxy wrote. And the key a rate limit counts it under.
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  ok,
  type Result,
} from "@keel-kit/result";
import { z } from "zod";
import { type Cidr, formatAddress, inPrefix, isV4, parseCidr, parseHop, slash64 } from "./ip.ts";

export const TrustedProxyFailures: Failures<{ bad_cidr: { entry: string } }> = defineFailures({
  bad_cidr: z.object({ entry: z.string() }),
});
export type TrustedProxyFailure = FailureOf<typeof TrustedProxyFailures>;
/** The design's name for the failure of parseTrustedProxies. */
export type BadCidr = TrustedProxyFailure;

/** The proxies whose X-Forwarded-For is believed. Build it with parseTrustedProxies. */
export interface TrustedProxies {
  /** Whether `address` (IPv4 or IPv6, bracketed, with a port or a zone id, or v4-mapped) lies in the list. */
  has(address: string): boolean;
}

/**
 * Parses a list of addresses and CIDR prefixes (IPv4 and IPv6). An empty list trusts nothing. Any entry that
 * is not a strict address or prefix (a hostname, /33 or /129, an empty or leading-zero prefix, an octet with a
 * leading zero, a zone id) fails the whole list: `entry` names the first, the message every one. Entries are
 * trimmed, and host bits under the prefix are ignored ("10.0.0.1/8" trusts all of 10.0.0.0/8). A /0 is
 * taken as given and believes X-Forwarded-For from every peer; list the proxies' own range instead.
 */
export function parseTrustedProxies(
  cidrs: readonly string[],
): Result<TrustedProxies, TrustedProxyFailure> {
  const parsed: Cidr[] = [];
  const bad: string[] = [];
  for (const entry of cidrs) {
    const c = parseCidr(entry.trim());
    if (c === undefined) bad.push(entry);
    else parsed.push(c);
  }
  const [first] = bad;
  if (first !== undefined)
    return err(
      TrustedProxyFailures.make(
        "bad_cidr",
        `not an IP address or CIDR prefix: ${bad.map((b) => JSON.stringify(b)).join(", ")}`,
        { entry: first },
      ),
    );
  return ok({
    has(address) {
      const a = parseHop(address);
      return a !== undefined && parsed.some((c) => inPrefix(a, c));
    },
  });
}

/** The peer in its normal form, or as given when it is not an address; "unknown" when empty. */
function peerText(peer: string): string {
  const a = parseHop(peer);
  if (a !== undefined) return formatAddress(a);
  const t = peer.trim();
  return t === "" ? "unknown" : t;
}

/**
 * The client's address in normal form (v4-mapped as IPv4, IPv6 compressed and lowercase, zone id and port
 * dropped). An untrusted peer is the client and its X-Forwarded-For is never read. Behind a trusted peer, the
 * hops are walked right to left past trusted ones; the first untrusted hop is the client. Hops left of it are
 * client-written and never read. When every hop is trusted the leftmost is the client; a hop that is not an
 * address ends the walk at the trusted hop right of it, so the clients of a proxy that writes one share its
 * address (and rate key) rather than taking a key the client chose.
 */
export function clientAddress(headers: Headers, peer: string, trusted: TrustedProxies): string {
  const normal = peerText(peer);
  if (!trusted.has(peer)) return normal;
  const xff = headers.get("x-forwarded-for");
  if (xff === null) return normal;
  let last = normal;
  const hops = xff.split(",").filter((h) => h.trim() !== "");
  for (let i = hops.length - 1; i >= 0; i--) {
    const a = parseHop(hops[i] ?? "");
    if (a === undefined) return last;
    last = formatAddress(a);
    if (!trusted.has(last)) return last;
  }
  return last;
}

/**
 * The rate key of an address: IPv4 (and v4-mapped) as the address; any other IPv6 address, an embedded IPv4
 * tail or a zone id included, widened to its /64 as "prefix::/64", since one subscriber is routinely handed a
 * whole /64. Text that is not an address comes back trimmed, never thrown.
 */
export function rateKey(address: string): string {
  const a = parseHop(address);
  if (a === undefined) return address.trim();
  return isV4(a) ? formatAddress(a) : `${formatAddress(slash64(a))}/64`;
}
