import { describe, expect, it } from "vitest";
import {
  DEFAULT_PUSH_SERVICE_SUFFIXES,
  MAX_ENDPOINT_LENGTH,
  parseSubscription,
} from "../src/index.ts";
import { exampleSubscription } from "../src/testing.ts";

const { p256dh, auth } = exampleSubscription();
const withEndpoint = (endpoint: string): unknown => ({ endpoint, keys: { p256dh, auth } });
const kindOf = (v: unknown, o?: Parameters<typeof parseSubscription>[1]): string => {
  const r = parseSubscription(v, o);
  return r.ok ? "ok" : r.error.kind;
};

describe("parseSubscription", () => {
  it("reads the browser's toJSON shape and returns the flat one", () => {
    const r = parseSubscription({
      endpoint: "https://web.push.apple.com/QGd-canary",
      expirationTime: null,
      keys: { p256dh, auth },
    });
    expect(r).toEqual({
      ok: true,
      value: { endpoint: "https://web.push.apple.com/QGd-canary", p256dh, auth },
    });
  });

  it("reads the flat shape", () => {
    expect(kindOf(exampleSubscription())).toBe("ok");
  });

  it.each([
    ["https://fcm.googleapis.com/fcm/send/canary"],
    ["https://updates.push.services.mozilla.com/wpush/v2/canary"],
    ["https://web.push.apple.com/canary"],
    ["https://wns2-db5p.notify.windows.com/w/?token=canary"],
    ["https://FCM.googleapis.com/fcm/send/canary"],
    ["https://fcm.googleapis.com:443/fcm/send/canary"],
  ])("accepts a known push service: %s", (endpoint) => {
    expect(kindOf(withEndpoint(endpoint))).toBe("ok");
  });

  it.each([
    ["http", "http://fcm.googleapis.com/fcm/send/canary", "invalid_endpoint"],
    ["another port", "https://fcm.googleapis.com:8443/fcm/send/canary", "invalid_endpoint"],
    ["IPv4", "https://203.0.113.7/send/canary", "invalid_endpoint"],
    ["IPv4 as one number", "https://3405803783/send/canary", "invalid_endpoint"],
    ["IPv4 in hex", "https://0xcb.0x0.0x71.0x7/send/canary", "invalid_endpoint"],
    ["IPv4 in octal", "https://0313.0.0161.07/send/canary", "invalid_endpoint"],
    ["IPv6", "https://[2001:db8::1]/send/canary", "invalid_endpoint"],
    ["loopback", "https://127.0.0.1/send/canary", "invalid_endpoint"],
    ["localhost", "https://localhost/send/canary", "unknown_push_service"],
    ["userinfo", "https://fcm.googleapis.com@push.example.com/send", "invalid_endpoint"],
    ["userinfo on a known host", "https://user@fcm.googleapis.com/send", "invalid_endpoint"], // leak-ok: an endpoint URL with userinfo, not an address
    ["fragment", "https://fcm.googleapis.com/send/canary#x", "invalid_endpoint"],
    ["trailing dot", "https://fcm.googleapis.com./send/canary", "invalid_endpoint"],
    ["line break inside", "https://fcm.goo\ngleapis.com/send", "invalid_endpoint"],
    ["tab inside", "https://fcm.googleapis.com/se\tnd", "invalid_endpoint"],
    ["leading space", " https://fcm.googleapis.com/send", "invalid_endpoint"],
    ["not a URL", "fcm.googleapis.com/send", "invalid_endpoint"],
    ["too long", `https://fcm.googleapis.com/${"a".repeat(2100)}`, "invalid_endpoint"],
    ["unknown host", "https://push.example.com/send/canary", "unknown_push_service"],
    ["suffix as a prefix", "https://fcm.googleapis.com.example.com/send", "unknown_push_service"],
    ["suffix glued on", "https://evilfcm.googleapis.com/send", "unknown_push_service"],
    ["suffix tail only", "https://googleapis.com/send", "unknown_push_service"],
  ])("refuses %s", (_, endpoint, kind) => {
    expect(kindOf(withEndpoint(endpoint))).toBe(kind);
  });

  it.each([
    ["not an object", "https://fcm.googleapis.com/x", "invalid_subscription"],
    ["null", null, "invalid_subscription"],
    ["an array", [], "invalid_subscription"],
    ["no endpoint", { keys: { p256dh, auth } }, "invalid_subscription"],
    ["no keys", { endpoint: "https://fcm.googleapis.com/x" }, "invalid_keys"],
    [
      "short p256dh",
      { endpoint: "https://fcm.googleapis.com/x", p256dh: p256dh.slice(4), auth },
      "invalid_keys",
    ],
    [
      "compressed p256dh",
      { endpoint: "https://fcm.googleapis.com/x", p256dh: `A${p256dh.slice(1)}`, auth },
      "invalid_keys",
    ],
    [
      "long auth",
      { endpoint: "https://fcm.googleapis.com/x", p256dh, auth: `${auth}AAAA` },
      "invalid_keys",
    ],
    [
      "auth in std base64",
      { endpoint: "https://fcm.googleapis.com/x", p256dh, auth: "yMnKy8zNzs/Q0dLT1NXW1w" },
      "invalid_keys",
    ],
  ])("refuses a subscription with %s", (_, v, kind) => {
    expect(kindOf(v)).toBe(kind);
  });

  it("tolerates = padding on the keys", () => {
    expect(
      kindOf({ endpoint: "https://fcm.googleapis.com/x", p256dh: `${p256dh}=`, auth: `${auth}==` }),
    ).toBe("ok");
  });

  it("accepts an extra host suffix only when given", () => {
    const v = withEndpoint("https://push.example.org/send/canary");
    expect(kindOf(v)).toBe("unknown_push_service");
    expect(kindOf(v, { extraHostSuffixes: ["push.example.org"] })).toBe("ok");
    expect(
      kindOf(withEndpoint("https://a.push.example.org/x"), {
        extraHostSuffixes: [".Push.Example.org"],
      }),
    ).toBe("ok");
  });

  it("throws on a malformed extra suffix", () => {
    expect(() =>
      parseSubscription(withEndpoint("https://x.example.org/"), { extraHostSuffixes: ["org"] }),
    ).toThrow();
  });

  it.each([
    ["https://localhost:8443/send"],
    ["https://localhost/send"],
    ["https://127.0.0.1:8443/send"],
    ["https://[::1]:8443/send"],
  ])("admits a loopback endpoint only with allowLocal: %s", (endpoint) => {
    expect(kindOf(withEndpoint(endpoint))).not.toBe("ok");
    expect(kindOf(withEndpoint(endpoint), { allowLocal: true })).toBe("ok");
  });

  it.each([["http://localhost:8080/send"], ["http://127.0.0.1:8080/send"]])(
    "refuses plain http even on a loopback host, which web-push cannot reach: %s",
    (endpoint) => {
      expect(kindOf(withEndpoint(endpoint), { allowLocal: true })).toBe("invalid_endpoint");
    },
  );

  it("takes an endpoint of exactly MAX_ENDPOINT_LENGTH characters and refuses one more", () => {
    const head = "https://fcm.googleapis.com/";
    const at = (n: number) => `${head}${"a".repeat(n - head.length)}`;
    expect(at(MAX_ENDPOINT_LENGTH)).toHaveLength(MAX_ENDPOINT_LENGTH);
    expect(kindOf(withEndpoint(at(MAX_ENDPOINT_LENGTH)))).toBe("ok");
    expect(kindOf(withEndpoint(at(MAX_ENDPOINT_LENGTH + 1)))).toBe("invalid_endpoint");
  });

  it.each([
    ["p256dh", { p256dh: `${"=".repeat(200_000)}x`, auth }],
    ["auth", { p256dh, auth: `${"=".repeat(200_000)}x` }],
  ])("refuses an over-long %s before decoding it, at once", (_, keys) => {
    // 200 000 characters took seconds with the quadratic padding regex; the length check is constant time.
    expect(kindOf({ endpoint: "https://fcm.googleapis.com/x", keys })).toBe("invalid_keys");
  });

  it("does not let allowLocal open a non-loopback IP or plain http elsewhere", () => {
    expect(kindOf(withEndpoint("http://203.0.113.7/send"), { allowLocal: true })).toBe(
      "invalid_endpoint",
    );
    expect(kindOf(withEndpoint("http://fcm.googleapis.com/send"), { allowLocal: true })).toBe(
      "invalid_endpoint",
    );
  });

  it("lists the four browser push services", () => {
    expect(DEFAULT_PUSH_SERVICE_SUFFIXES).toEqual([
      "fcm.googleapis.com",
      "push.services.mozilla.com",
      "push.apple.com",
      "notify.windows.com",
    ]);
  });
});
