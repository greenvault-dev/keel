import { describe, expect, it } from "vitest";
import {
  isIpLiteral,
  isLoopbackHost,
  parseTrustedProxies,
  rateKey,
  TrustedProxyFailures,
} from "../src/index.ts";

describe("parseTrustedProxies", () => {
  it.each([
    ["a hostname", "proxy.example"],
    ["/33", "10.0.0.0/33"],
    ["/129", "2001:db8::/129"],
    ["an empty prefix", "10.0.0.0/"],
    ["a leading-zero prefix", "10.0.0.0/08"],
    ["a leading-zero octet", "010.0.0.1"],
    ["an octet above 255", "10.0.0.256"],
    ["three octets", "10.0.0"],
    ["two slashes", "10.0.0.0/8/8"],
    ["a negative prefix", "10.0.0.0/-1"],
    ["a zone id", "fe80::1%eth0/64"],
    ["brackets", "[2001:db8::1]"],
    ["a port", "10.0.0.1:80"],
    ["an empty entry", ""],
    ["a lone slash", "/8"],
    ["two double colons", "2001::db8::1"],
    ["nine IPv6 words", "1:2:3:4:5:6:7:8:9"],
    ["a five-digit word", "2001:db8::12345"],
    ["a hex prefix", "10.0.0.0/0x8"],
  ])("refuses %s and names it", (_label, entry) => {
    const r = parseTrustedProxies(["10.0.0.0/8", entry]);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(TrustedProxyFailures.is(r.error)).toBe(true);
    expect(r.error.entry).toBe(entry);
    expect(r.error.message).toContain(JSON.stringify(entry));
  });

  it("names every bad entry in the message", () => {
    const r = parseTrustedProxies(["bad-one", "10.0.0.0/8", "10.0.0.0/40"]);
    expect(r.ok ? undefined : [r.error.entry, r.error.message]).toEqual([
      "bad-one",
      'not an IP address or CIDR prefix: "bad-one", "10.0.0.0/40"',
    ]);
  });

  it("trusts nothing when empty", () => {
    const r = parseTrustedProxies([]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(["127.0.0.1", "::1", "10.0.0.1"].some((a) => r.value.has(a))).toBe(false);
  });

  it.each([
    ["10.0.0.0/8", "10.255.255.255", true],
    ["10.0.0.0/8", "11.0.0.0", false],
    ["10.1.2.3/8", "10.9.9.9", true],
    ["192.0.2.7", "192.0.2.7", true],
    ["192.0.2.7", "192.0.2.8", false],
    ["0.0.0.0/0", "203.0.113.1", true],
    ["0.0.0.0/0", "2001:db8::1", false],
    ["::/0", "2001:db8::1", true],
    ["10.0.0.0/8", "::ffff:10.1.1.1", true],
    ["::ffff:10.0.0.0/104", "10.1.1.1", true],
    ["2001:db8::/32", "2001:DB8:0:1::5", true],
    ["2001:db8::/32", "2001:db9::1", false],
    ["fe80::/10", "fe80::1%eth0", true],
    ["172.16.0.0/12", "172.31.255.255", true],
    ["172.16.0.0/12", "172.32.0.0", false],
    ["10.0.0.0/8", "garbage", false],
    ["10.0.0.0/8", "", false],
  ])("%s has %s: %s", (cidr, address, expected) => {
    const r = parseTrustedProxies([` ${cidr} `]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.has(address)).toBe(expected);
  });
});

describe("rateKey", () => {
  it.each([
    ["198.51.100.1", "198.51.100.1"],
    ["::ffff:198.51.100.1", "198.51.100.1"],
    ["::1", "::/64"],
    ["2001:db8:aaaa:bbbb:cccc:dddd:eeee:ffff", "2001:db8:aaaa:bbbb::/64"],
    ["2001:db8:aaaa:bbbb::1", "2001:db8:aaaa:bbbb::/64"],
    ["2001:db8::ffff:1.2.3.4", "2001:db8::/64"],
    ["::1.2.3.4", "::/64"],
    ["fe80::1%25eth0", "fe80::/64"],
    ["[2001:db8::1]:8080", "2001:db8::/64"],
  ])("%s is keyed %s", (address, key) => {
    expect(rateKey(address)).toBe(key);
  });

  it("gives one key to every address of one /64", () => {
    const keys = new Set(
      ["2001:db8:1:2::1", "2001:db8:1:2:ffff:ffff:ffff:ffff", "2001:db8:1:2:0:0:1.2.3.4"].map(
        rateKey,
      ),
    );
    expect([...keys]).toEqual(["2001:db8:1:2::/64"]);
  });

  it.each([[""], ["unknown"], [":::"], ["1.2.3.4.5"], ["\u0000"], ["[::1"], ["a".repeat(10_000)]])(
    "never throws on %j",
    (garbage) => {
      expect(() => rateKey(garbage)).not.toThrow();
    },
  );
});

describe("isLoopbackHost", () => {
  it.each([
    ["localhost", true],
    ["LOCALHOST", true],
    ["localhost.", true],
    ["app.localhost", true],
    ["127.0.0.1", true],
    ["127.255.0.9", true],
    ["::1", true],
    ["[::1]", true],
    ["0:0:0:0:0:0:0:1", true],
    ["::ffff:127.0.0.1", true],
    ["0.0.0.0", false],
    ["::", false],
    ["128.0.0.1", false],
    ["localhost.example", false],
    ["notlocalhost", false],
    [".localhost", false],
    ["localhost:3000", false],
    ["127.0.0.1:3000", false],
    ["127.1", false],
    ["0177.0.0.1", false],
    ["", false],
    ["::2", false],
  ])("%s: %s", (host, expected) => {
    expect(isLoopbackHost(host)).toBe(expected);
  });
});

describe("isLoopbackHost with subdomains: false", () => {
  it.each([
    ["localhost", true],
    ["LOCALHOST", true],
    ["localhost.", false],
    ["LOCALHOST.", false],
    ["[::1]", true],
    ["127.0.0.2", true],
    ["app.localhost", false],
    ["app.localhost.", false],
  ])("%s: %s", (host, expected) => {
    expect(isLoopbackHost(host, { subdomains: false })).toBe(expected);
  });
});

describe("isIpLiteral", () => {
  it.each([
    ["192.0.2.1", true],
    ["[2001:db8::1]", true],
    ["2001:db8::1", true],
    ["[fe80::1%25eth0]", true],
    ["::ffff:192.0.2.1", true],
    ["push.example.com", false],
    ["localhost", false],
    ["1.2.3", false],
    ["01.2.3.4", false],
    ["192.0.2.1:443", false],
    ["[push.example.com]", false],
    ["", false],
  ])("%s: %s", (host, expected) => {
    expect(isIpLiteral(host)).toBe(expected);
  });
});
