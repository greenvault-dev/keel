import { describe, expect, it } from "vitest";
import {
  allowLoopbackOrigins,
  checkEmbed,
  checkHost,
  checkOrigin,
  type EmbedPolicy,
  isJsonContentType,
  LoopbackOriginAllowance,
} from "../src/index.ts";

describe("allowLoopbackOrigins", () => {
  it.each([
    ["production", "127.0.0.1", "production"],
    ["production", "localhost", "production"],
    ["development", "0.0.0.0", "non_loopback_bind"],
    ["development", "::", "non_loopback_bind"],
    ["test", "192.0.2.1", "non_loopback_bind"],
    ["development", "localhost.example", "non_loopback_bind"],
  ] as const)("refuses mode %s with bind %s (%s)", (mode, bindHost, reason) => {
    const r = allowLoopbackOrigins({ mode, bindHost });
    expect(r.ok ? undefined : [r.error.kind, r.error.reason]).toEqual(["not_armed", reason]);
  });

  it.each([
    ["development", "127.0.0.1"],
    ["test", "::1"],
    ["development", "localhost"],
  ] as const)("arms mode %s with bind %s", (mode, bindHost) => {
    const r = allowLoopbackOrigins({ mode, bindHost });
    expect(r.ok && r.value instanceof LoopbackOriginAllowance).toBe(true);
  });

  it("ignores a forged allowance", () => {
    // A value that passes the type but was never armed: the runtime brand check must refuse it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the forgery under test
    const forged = Object.create(LoopbackOriginAllowance.prototype) as LoopbackOriginAllowance;
    const req = new Request("http://localhost:3000/x", {
      method: "POST",
      headers: { origin: "http://localhost:5173", "sec-fetch-site": "same-site" },
    });
    const r = checkOrigin(req, {
      expect: { kind: "request-host" },
      ambientCredential: true,
      loopback: forged,
    });
    expect(r.ok ? r.value : r.error.kind).toBe("same_site");
  });
});

const POLICY: EmbedPolicy = {
  allowedOrigins: ["https://partner.example", "https://Shop.Example:8443/"],
  allowNoOrigin: false,
  allowSameOrigin: false,
};
const embedReq = (origin?: string, url = "https://app.example/embed/1"): Request =>
  new Request(url, origin === undefined ? {} : { headers: { origin } });

describe("checkEmbed", () => {
  it.each([
    ["a listed origin", "https://partner.example", {}, "https://partner.example"],
    ["a listed origin, normalised", "https://shop.example:8443", {}, "https://shop.example:8443"],
    ["no Origin with allowNoOrigin", undefined, { allowNoOrigin: true }, null],
    ["its own origin with allowSameOrigin", "https://app.example", { allowSameOrigin: true }, null],
  ])("allows %s", (_label, origin, over, acao) => {
    const r = checkEmbed(embedReq(origin), { ...POLICY, ...over });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.get("vary")).toBe("Origin");
    expect(r.value.get("access-control-allow-origin")).toBe(acao);
    expect(r.value.has("access-control-allow-credentials")).toBe(false);
  });

  it.each([
    ["an unlisted origin", "https://evil.example", {}],
    ["a listed host over http", "http://partner.example", {}],
    ["a listed host on another port", "https://partner.example:444", {}],
    ["a suffix trick", "https://partner.example.evil.example", {}],
    ["a subdomain of a listed origin", "https://a.partner.example", {}],
    ["Origin null", "null", {}],
    ["Origin null even when listed", "null", { allowedOrigins: ["null"] }],
    ["a garbage Origin", "partner.example", {}],
    ["no Origin without allowNoOrigin", undefined, {}],
    ["its own origin without allowSameOrigin", "https://app.example", {}],
  ])("refuses %s", (_label, origin, over) => {
    const r = checkEmbed(embedReq(origin), { ...POLICY, ...over });
    expect(r.ok ? "allowed" : r.error.kind).toBe("origin_not_allowed");
  });
});

describe("checkHost", () => {
  const pin = ["app.example", "localhost:3000"];
  it.each([
    ["https://app.example/", true],
    ["http://APP.example/", true],
    ["https://app.example:443/", true],
    ["http://localhost:3000/", true],
    ["http://localhost:3001/", false],
    ["http://localhost/", false],
    ["https://app.example./", false],
    ["https://evil.example/", false],
    ["https://app.example.evil.example/", false],
    ["https://app.example:8443/", false],
  ])("%s: %s", (url, expected) => {
    expect(checkHost(new Request(url), pin)).toBe(expected);
  });
});

describe("isJsonContentType", () => {
  it.each([
    ["application/json", true],
    ["Application/JSON; charset=utf-8", true],
    ["application/merge-patch+json", true],
    ["application/problem+json;charset=utf-8", true],
    ["text/plain", false],
    ["application/x-www-form-urlencoded", false],
    ["multipart/form-data; boundary=x", false],
    ["application/jsonp", false],
    ["text/json", false],
    ["application/json-seq", false],
    ["", false],
  ])("%j: %s", (type, expected) => {
    const h = new Headers(type === "" ? {} : { "content-type": type });
    expect(isJsonContentType(h)).toBe(expected);
  });
});
