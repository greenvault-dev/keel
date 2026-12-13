// http-guard/testing (neutral): the hostile tables of the client address and the origin check, as data, and
// as contracts for any implementation or wrapper with the same signature. No seam is owned here.
import {
  type Contract,
  defineContract,
  type RunOptions,
  runContract,
  type TestApi,
} from "@keel-kit/contract-kit";
import type { Result } from "@keel-kit/result";
import { parseTrustedProxies, type TrustedProxies } from "./address.ts";
import {
  allowLoopbackOrigins,
  type CheckOriginOptions,
  type OriginExpectation,
  type OriginFailure,
  type OriginPass,
} from "./origin.ts";

// ---- client address ----------------------------------------------------------------------------------------

export interface ClientAddressCase {
  readonly name: string;
  /** The socket peer as the server reports it. */
  readonly peer: string;
  /** One X-Forwarded-For header per entry, in order; none when empty. */
  readonly forwardedFor: readonly string[];
  /** The trusted-proxy list. */
  readonly trusted: readonly string[];
  /** The expected clientAddress. */
  readonly address: string;
  /** The expected rateKey of that address. */
  readonly rateKey: string;
}

const PROXIES = ["10.0.0.0/8", "2001:db8:ffff::/48"] as const;

/** Spoofed left hops, untrusted peers, v4-mapped addresses, zone ids, ports and embedded-IPv4 /64s. */
export const clientAddressTable: readonly ClientAddressCase[] = [
  {
    name: "an untrusted peer is the client; its X-Forwarded-For is ignored",
    peer: "203.0.113.9",
    forwardedFor: ["198.51.100.1"],
    trusted: PROXIES,
    address: "203.0.113.9",
    rateKey: "203.0.113.9",
  },
  {
    name: "an empty trusted list trusts no peer, loopback included",
    peer: "127.0.0.1",
    forwardedFor: ["198.51.100.1"],
    trusted: [],
    address: "127.0.0.1",
    rateKey: "127.0.0.1",
  },
  {
    name: "a trusted peer's single hop is the client",
    peer: "10.0.0.2",
    forwardedFor: ["198.51.100.1"],
    trusted: PROXIES,
    address: "198.51.100.1",
    rateKey: "198.51.100.1",
  },
  {
    name: "spoofed hops left of the appended one are never read",
    peer: "10.0.0.2",
    forwardedFor: ["192.0.2.66, 192.0.2.77, 198.51.100.1"],
    trusted: PROXIES,
    address: "198.51.100.1",
    rateKey: "198.51.100.1",
  },
  {
    name: "a spoofed trusted address left of the client does not move it",
    peer: "10.0.0.2",
    forwardedFor: ["10.0.0.9, 198.51.100.1"],
    trusted: PROXIES,
    address: "198.51.100.1",
    rateKey: "198.51.100.1",
  },
  {
    name: "trusted hops are walked past right to left",
    peer: "10.0.0.2",
    forwardedFor: ["192.0.2.66, 198.51.100.1, 10.0.0.3"],
    trusted: PROXIES,
    address: "198.51.100.1",
    rateKey: "198.51.100.1",
  },
  {
    name: "an all-trusted chain yields its leftmost hop",
    peer: "10.0.0.2",
    forwardedFor: ["10.0.0.7, 10.0.0.3"],
    trusted: PROXIES,
    address: "10.0.0.7",
    rateKey: "10.0.0.7",
  },
  {
    name: "repeated X-Forwarded-For headers read as one list",
    peer: "10.0.0.2",
    forwardedFor: ["192.0.2.66", "198.51.100.1"],
    trusted: PROXIES,
    address: "198.51.100.1",
    rateKey: "198.51.100.1",
  },
  {
    name: "a hop that is not an address ends the walk at the trusted hop right of it",
    peer: "10.0.0.2",
    forwardedFor: ["198.51.100.1, not-an-address, 10.0.0.3"],
    trusted: PROXIES,
    address: "10.0.0.3",
    rateKey: "10.0.0.3",
  },
  {
    name: "a trusted peer without X-Forwarded-For is the client",
    peer: "10.0.0.2",
    forwardedFor: [],
    trusted: PROXIES,
    address: "10.0.0.2",
    rateKey: "10.0.0.2",
  },
  {
    name: "a trusted peer with an empty X-Forwarded-For is the client",
    peer: "10.0.0.2",
    forwardedFor: [" , "],
    trusted: PROXIES,
    address: "10.0.0.2",
    rateKey: "10.0.0.2",
  },
  {
    name: "a v4-mapped untrusted peer is its IPv4 form",
    peer: "::ffff:203.0.113.9",
    forwardedFor: ["198.51.100.1"],
    trusted: PROXIES,
    address: "203.0.113.9",
    rateKey: "203.0.113.9",
  },
  {
    name: "a v4-mapped peer is trusted by an IPv4 prefix",
    peer: "::ffff:10.0.0.2",
    forwardedFor: ["198.51.100.1"],
    trusted: PROXIES,
    address: "198.51.100.1",
    rateKey: "198.51.100.1",
  },
  {
    name: "a v4-mapped hop is its IPv4 form",
    peer: "10.0.0.2",
    forwardedFor: ["::FFFF:198.51.100.1"],
    trusted: PROXIES,
    address: "198.51.100.1",
    rateKey: "198.51.100.1",
  },
  {
    name: "a zone id is dropped and the address widened to /64",
    peer: "fe80::1%eth0",
    forwardedFor: [],
    trusted: PROXIES,
    address: "fe80::1",
    rateKey: "fe80::/64",
  },
  {
    name: "an IPv6 client behind a trusted proxy is widened to /64",
    peer: "10.0.0.2",
    forwardedFor: ["2001:DB8:1:2:3:4:5:6"],
    trusted: PROXIES,
    address: "2001:db8:1:2:3:4:5:6",
    rateKey: "2001:db8:1:2::/64",
  },
  {
    name: "an embedded IPv4 tail is two words of the address, widened to /64",
    peer: "10.0.0.2",
    forwardedFor: ["64:ff9b::192.0.2.33"],
    trusted: PROXIES,
    address: "64:ff9b::c000:221",
    rateKey: "64:ff9b::/64",
  },
  {
    name: "an embedded IPv4 tail after five words keeps the /64 boundary",
    peer: "10.0.0.2",
    forwardedFor: ["2001:db8:1:2:3:4:192.0.2.33"],
    trusted: PROXIES,
    address: "2001:db8:1:2:3:4:c000:221",
    rateKey: "2001:db8:1:2::/64",
  },
  {
    name: "a trusted IPv6 proxy passes an IPv4 client",
    peer: "2001:db8:ffff::2",
    forwardedFor: ["198.51.100.1"],
    trusted: PROXIES,
    address: "198.51.100.1",
    rateKey: "198.51.100.1",
  },
  {
    name: "ports on hops are dropped",
    peer: "10.0.0.2",
    forwardedFor: ["[2001:db8::7]:443, 198.51.100.1:5555"],
    trusted: ["10.0.0.0/8", "198.51.100.1"],
    address: "2001:db8::7",
    rateKey: "2001:db8::/64",
  },
  {
    name: "an untrusted peer one address outside the prefix is the client",
    peer: "11.0.0.0",
    forwardedFor: ["198.51.100.1"],
    trusted: PROXIES,
    address: "11.0.0.0",
    rateKey: "11.0.0.0",
  },
  {
    name: "an IPv4 prefix does not trust the IPv6 address with the same bits",
    peer: "a00:2::",
    forwardedFor: ["198.51.100.1"],
    trusted: PROXIES,
    address: "a00:2::",
    rateKey: "a00:2::/64",
  },
  {
    name: "a missing peer is unknown",
    peer: "",
    forwardedFor: ["198.51.100.1"],
    trusted: PROXIES,
    address: "unknown",
    rateKey: "unknown",
  },
];

/** What clientAddressContract runs against: clientAddress, rateKey and parseTrustedProxies, or wrappers. */
export interface ClientAddressSubject {
  clientAddress(headers: Headers, peer: string, trusted: TrustedProxies): string;
  rateKey(address: string): string;
}

const headersOf = (forwardedFor: readonly string[]): Headers => {
  const h = new Headers();
  for (const v of forwardedFor) h.append("x-forwarded-for", v);
  return h;
};

export const clientAddressContract: Contract<ClientAddressSubject> = defineContract(
  "client-address",
  clientAddressTable.map((c) => ({
    name: c.name,
    run(s: ClientAddressSubject, ctx) {
      const trusted = parseTrustedProxies(c.trusted);
      if (!trusted.ok) throw new Error(`bad table entry: ${trusted.error.message}`);
      const address = s.clientAddress(headersOf(c.forwardedFor), c.peer, trusted.value);
      ctx.equal(address, c.address, "address");
      ctx.equal(s.rateKey(address), c.rateKey, "rate key");
    },
  })),
);

export const describeClientAddressConformance = (
  make: () => ClientAddressSubject | Promise<ClientAddressSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(clientAddressContract, make, api, o);

// ---- origin ------------------------------------------------------------------------------------------------

export type OriginOutcome = OriginPass | OriginFailure["kind"];

export interface OriginCase {
  readonly name: string;
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly expect: OriginExpectation;
  readonly ambientCredential: boolean;
  /** Whether the case passes an armed loopback allowance. */
  readonly loopbackArmed: boolean;
  readonly outcome: OriginOutcome;
}

const APP = "https://app.site.example";
const OWN: OriginExpectation = { kind: "request-host" };
const LISTED: OriginExpectation = { kind: "hosts", hosts: ["a.example", "b.example"] };

const post = (
  name: string,
  headers: Readonly<Record<string, string>>,
  outcome: OriginOutcome,
  more?: Partial<OriginCase>,
): OriginCase => ({
  name,
  method: "POST",
  url: `${APP}/api/thing`,
  headers,
  expect: OWN,
  ambientCredential: true,
  loopbackArmed: false,
  outcome,
  ...more,
});

/**
 * Sec-Fetch-Site first, same-site refusal for sibling subdomains, the Origin and Referer fallback, one listed
 * host riding into another, http to https behind TLS, prefix and suffix tricks, and the loopback allowance only
 * when armed.
 */
export const originMatrix: readonly OriginCase[] = [
  post("a GET passes whatever its origin", { "sec-fetch-site": "cross-site" }, "safe_method", {
    method: "GET",
  }),
  post("HEAD passes", { origin: "https://evil.example" }, "safe_method", { method: "HEAD" }),
  post("OPTIONS passes", { origin: "https://evil.example" }, "safe_method", { method: "OPTIONS" }),
  post(
    "a cross-site POST without an ambient credential passes",
    { "sec-fetch-site": "cross-site", origin: "https://evil.example" },
    "no_ambient_credential",
    { ambientCredential: false },
  ),
  post("Sec-Fetch-Site same-origin passes", { "sec-fetch-site": "same-origin" }, "same_origin"),
  post(
    "a sibling subdomain is same_site, refused",
    { "sec-fetch-site": "same-site", origin: "https://evil.site.example" },
    "same_site",
  ),
  post(
    "Sec-Fetch-Site same-site wins over a matching Origin",
    { "sec-fetch-site": "same-site", origin: APP },
    "same_site",
  ),
  post(
    "Sec-Fetch-Site cross-site wins over a matching Origin",
    { "sec-fetch-site": "cross-site", origin: APP },
    "cross_site",
  ),
  post(
    "a sibling subdomain without Sec-Fetch-Site is cross_site",
    { origin: "https://evil.site.example" },
    "cross_site",
  ),
  post(
    "Sec-Fetch-Site none falls back to the Origin",
    { "sec-fetch-site": "none", origin: APP },
    "same_origin",
  ),
  post("a matching Origin passes", { origin: APP }, "same_origin"),
  post("Origin null is cross_site", { origin: "null" }, "cross_site"),
  post(
    "Origin null does not fall back to the Referer",
    { origin: "null", referer: `${APP}/page` },
    "cross_site",
  ),
  post(
    "a garbage Origin is cross_site",
    { origin: "not a url", referer: `${APP}/page` },
    "cross_site",
  ),
  post(
    "without an Origin a matching Referer passes",
    { referer: `${APP}/page?q=1` },
    "same_origin",
  ),
  post(
    "without an Origin a foreign Referer is cross_site",
    { referer: "https://evil.example/" },
    "cross_site",
  ),
  post("neither Origin nor Referer is cross_site", {}, "cross_site"),
  post(
    "an Origin with the same host over https passes behind TLS termination",
    { origin: APP },
    "same_origin",
    {
      url: "http://app.site.example/api/thing",
    },
  ),
  post(
    "a host-prefix trick is cross_site",
    { origin: "https://evil-app.site.example" },
    "cross_site",
  ),
  post(
    "a host-suffix trick is cross_site",
    { origin: "https://app.site.example.evil.example" },
    "cross_site",
  ),
  post(
    "a userinfo trick is cross_site",
    { origin: "https://app.site.example@example.com" },
    "cross_site",
  ),
  post(
    "another port of the same host is cross_site",
    { origin: "https://app.site.example:8443" },
    "cross_site",
  ),
  post("an upper-case Origin host passes", { origin: "HTTPS://APP.SITE.EXAMPLE" }, "same_origin"),
  post("DELETE is guarded like POST", { origin: "https://evil.example" }, "cross_site", {
    method: "DELETE",
  }),
  post("a listed host's own Origin passes", { origin: "https://a.example" }, "same_origin", {
    url: "https://a.example/api",
    expect: LISTED,
  }),
  post(
    "one listed host riding into another is cross_site",
    { origin: "https://b.example" },
    "cross_site",
    {
      url: "https://a.example/api",
      expect: LISTED,
    },
  ),
  post(
    "an unlisted request host is cross_site even from itself",
    { origin: "https://c.example" },
    "cross_site",
    {
      url: "https://c.example/api",
      expect: LISTED,
    },
  ),
  post(
    "an unlisted request host is cross_site even with Sec-Fetch-Site same-origin",
    { "sec-fetch-site": "same-origin" },
    "cross_site",
    { url: "https://c.example/api", expect: LISTED },
  ),
  post(
    "an armed allowance passes a loopback Origin on another port",
    { "sec-fetch-site": "same-site", origin: "http://localhost:5173" },
    "same_origin",
    { url: "http://localhost:3000/api", loopbackArmed: true },
  ),
  post(
    "an armed allowance passes 127.0.0.1 on another port",
    { origin: "http://127.0.0.1:5173" },
    "same_origin",
    { url: "http://localhost:3000/api", loopbackArmed: true },
  ),
  post(
    "without the allowance a loopback Origin on another port is same_site",
    { "sec-fetch-site": "same-site", origin: "http://localhost:5173" },
    "same_site",
    { url: "http://localhost:3000/api" },
  ),
  post(
    "an armed allowance does not pass a foreign Origin",
    { "sec-fetch-site": "cross-site", origin: "https://evil.example" },
    "cross_site",
    { url: "http://localhost:3000/api", loopbackArmed: true },
  ),
  post(
    "an armed allowance does not pass a name that merely contains localhost",
    { origin: "http://localhost.evil.example:5173" },
    "cross_site",
    { url: "http://localhost:3000/api", loopbackArmed: true },
  ),
];

/** What originContract runs against: checkOrigin, or a wrapper with its signature. */
export type OriginCheck = (
  req: Request,
  o: CheckOriginOptions,
) => Result<OriginPass, OriginFailure>;

/** The armed allowance the loopback cases pass. */
function armed(): CheckOriginOptions["loopback"] {
  const a = allowLoopbackOrigins({ mode: "development", bindHost: "127.0.0.1" });
  if (!a.ok) throw new Error(a.error.message);
  return a.value;
}

/** The Request of one matrix row. */
export function originRequest(c: OriginCase): Request {
  return new Request(c.url, { method: c.method, headers: c.headers });
}

export const originContract: Contract<OriginCheck> = defineContract(
  "origin",
  originMatrix.map((c) => ({
    name: c.name,
    run(check: OriginCheck, ctx) {
      const loopback = c.loopbackArmed ? armed() : undefined;
      const r = check(originRequest(c), {
        expect: c.expect,
        ambientCredential: c.ambientCredential,
        ...(loopback === undefined ? {} : { loopback }),
      });
      ctx.equal(r.ok ? r.value : r.error.kind, c.outcome, "outcome");
    },
  })),
);

export const describeOriginConformance = (
  make: () => OriginCheck | Promise<OriginCheck>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(originContract, make, api, o);
