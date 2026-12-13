// IPv4 and IPv6 text to bytes and back, CIDR prefixes and the /64 rate key, without node:net. Every address is
// held as 16 bytes: an IPv4 address as its IPv4-mapped form (::ffff:a.b.c.d), so one prefix match serves both
// families and a mapped peer is the same client as its IPv4 form.

/** An address as 16 bytes; IPv4 is stored mapped. */
export type Address = Uint8Array;

const V4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const OCTET = /^(?:0|[1-9]\d{0,2})$/;
const HEXTET = /^[0-9a-fA-F]{1,4}$/;
const MAPPED_HEAD = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff] as const;

/** Four strict decimal octets: no leading zero, none above 255. */
function parseV4(text: string): number[] | undefined {
  const m = V4.exec(text);
  if (m === null) return undefined;
  const octets = m.slice(1).map((o) => (OCTET.test(o) ? Number(o) : 256));
  return octets.every((o) => o <= 255) ? octets : undefined;
}

/** The words of one side of "::"; only the last group of the last side may be a dotted IPv4 tail. */
function wordsOf(part: string, last: boolean): number[] | undefined {
  if (part === "") return [];
  const out: number[] = [];
  const groups = part.split(":");
  for (const [i, g] of groups.entries()) {
    if (last && i === groups.length - 1 && g.includes(".")) {
      const v4 = parseV4(g);
      if (v4 === undefined) return undefined;
      out.push(((v4[0] ?? 0) << 8) | (v4[1] ?? 0), ((v4[2] ?? 0) << 8) | (v4[3] ?? 0));
    } else if (HEXTET.test(g)) out.push(Number.parseInt(g, 16));
    else return undefined;
  }
  return out;
}

/** Hex groups and an optional dotted IPv4 tail, with at most one "::". */
function parseV6(text: string): Address | undefined {
  const halves = text.split("::");
  if (halves.length > 2) return undefined;
  const [headText = "", tailText] = halves;
  const head = wordsOf(headText, tailText === undefined);
  const tail = tailText === undefined ? [] : wordsOf(tailText, true);
  if (head === undefined || tail === undefined) return undefined;
  const fill = 8 - head.length - tail.length;
  // Without "::" all eight words are given; with it, it stands for at least one zero word.
  if (tailText === undefined ? fill !== 0 : fill < 1) return undefined;
  const all = [...head, ...Array.from({ length: fill }, () => 0), ...tail];
  const bytes = new Uint8Array(16);
  for (const [i, w] of all.entries()) {
    bytes[2 * i] = w >> 8;
    bytes[2 * i + 1] = w & 0xff;
  }
  return bytes;
}

function mapped(v4: readonly number[]): Address {
  return Uint8Array.from([...MAPPED_HEAD, ...v4]);
}

/** Whether the address is IPv4 (held mapped). */
export function isV4(a: Address): boolean {
  return MAPPED_HEAD.every((b, i) => a[i] === b);
}

/**
 * A bare address: dotted IPv4, or IPv6 with an optional zone id (dropped). No brackets, no port, no
 * surrounding space. Anything else is undefined.
 */
export function parseAddress(text: string): Address | undefined {
  if (text.includes(":")) {
    const zone = text.indexOf("%");
    // A zone id names an interface of the receiving host; it never changes who the client is.
    if (zone === 0 || zone === text.length - 1) return undefined;
    return parseV6(zone === -1 ? text : text.slice(0, zone));
  }
  const v4 = parseV4(text);
  return v4 === undefined ? undefined : mapped(v4);
}

/**
 * One address as a proxy or a socket writes it: bare, "[v6]" or "[v6]:port", or "v4:port"; space around it
 * is ignored.
 */
export function parseHop(text: string): Address | undefined {
  const t = text.trim();
  if (t.startsWith("[")) {
    const close = t.indexOf("]");
    if (close === -1) return undefined;
    const rest = t.slice(close + 1);
    if (rest !== "" && !/^:\d{1,5}$/.test(rest)) return undefined;
    return parseAddress(t.slice(1, close));
  }
  const port = /^([\d.]+):\d{1,5}$/.exec(t);
  return parseAddress(port === null ? t : (port[1] ?? ""));
}

const hex = (ws: number[]): string => ws.map((w) => w.toString(16)).join(":");

/** IPv4 dotted; IPv6 in the RFC 5952 form: lowercase, no leading zeros, the longest zero run as "::". */
export function formatAddress(a: Address): string {
  if (isV4(a)) return Array.from(a.subarray(12)).join(".");
  const words = Array.from({ length: 8 }, (_, i) => ((a[2 * i] ?? 0) << 8) | (a[2 * i + 1] ?? 0));
  let best = -1;
  let bestLen = 1;
  for (let i = 0; i < 8; ) {
    if (words[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && words[j] === 0) j++;
    if (j - i > bestLen) {
      best = i;
      bestLen = j - i;
    }
    i = j;
  }
  if (best === -1) return hex(words);
  return `${hex(words.slice(0, best))}::${hex(words.slice(best + bestLen))}`;
}

/** An address prefix, held on the 16-byte form: an IPv4 /n is the mapped /(96 + n). */
export interface Cidr {
  readonly base: Address;
  readonly bits: number;
}

const PREFIX = /^(?:0|[1-9]\d{0,2})$/;

/**
 * "address" or "address/prefix": strict dotted IPv4 with /0 to /32, or IPv6 with /0 to /128; no zone id, no
 * brackets, no leading zero in the prefix. Host bits under the prefix are allowed and ignored.
 */
export function parseCidr(entry: string): Cidr | undefined {
  const parts = entry.split("/");
  if (parts.length > 2) return undefined;
  const [addressText = "", prefixText] = parts;
  if (addressText.includes("%")) return undefined;
  const base = parseAddress(addressText);
  if (base === undefined) return undefined;
  const v4Text = !addressText.includes(":");
  const max = v4Text ? 32 : 128;
  if (prefixText !== undefined && !PREFIX.test(prefixText)) return undefined;
  const n = prefixText === undefined ? max : Number(prefixText);
  if (n > max) return undefined;
  return { base, bits: v4Text ? 96 + n : n };
}

/** Whether the first `bits` bits of the two addresses agree. */
export function inPrefix(a: Address, c: Cidr): boolean {
  for (let bit = 0; bit < c.bits; bit += 8) {
    const take = Math.min(8, c.bits - bit);
    const mask = (0xff << (8 - take)) & 0xff;
    const i = bit / 8;
    if (((a[i] ?? 0) & mask) !== ((c.base[i] ?? 0) & mask)) return false;
  }
  return true;
}

/** The address with everything after the first 64 bits set to zero. */
export function slash64(a: Address): Address {
  const out = Uint8Array.from(a);
  out.fill(0, 8);
  return out;
}

const LOCALHOST = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*localhost$/;

/** What a loopback check admits beyond the addresses and `localhost` itself. */
export interface LoopbackOptions {
  /**
   * Admit names under localhost (`app.localhost`) and a trailing dot (`localhost.`). Default true. A caller
   * that connects by name sets false: only the bare name `localhost` resolves to this machine on every system
   * resolver, while a fully qualified `localhost.` can be sent to DNS like any other name.
   */
  readonly subdomains?: boolean;
}

/**
 * Whether `host` (a bind address or a URL hostname, IPv6 bare or in brackets) names loopback: localhost,
 * *.localhost and one trailing dot (neither with `subdomains: false`), 127.0.0.0/8, ::1 and
 * ::ffff:127.0.0.0/104. A port is not accepted.
 */
export function isLoopbackHost(host: string, o?: LoopbackOptions): boolean {
  const h = host.trim().toLowerCase();
  const bare = h.startsWith("[") && h.endsWith("]") ? h.slice(1, -1) : h;
  if (o?.subdomains === false) {
    if (bare === "localhost") return true;
  } else if (LOCALHOST.test(bare.endsWith(".") ? bare.slice(0, -1) : bare)) return true;
  const a = parseAddress(bare);
  if (a === undefined) return false;
  if (isV4(a)) return a[12] === 127;
  return a.every((b, i) => b === (i === 15 ? 1 : 0));
}

/**
 * Whether `host` is an IP address rather than a name: dotted IPv4, or IPv6 bare or in brackets (a zone id
 * allowed), as a URL hostname or a bind address writes it. Space around it and a port are not accepted.
 * Only strict dotted decimal counts as IPv4, which is how the URL parser writes every IPv4 form.
 */
export function isIpLiteral(host: string): boolean {
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  return parseAddress(bare) !== undefined;
}
