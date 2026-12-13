import { seededRandom } from "@keel-kit/base/testing/random";
import { defineFailures, type FailureOf } from "@keel-kit/result";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  defineErrorCatalog,
  type FailureSet,
  HTTP_STATUS,
  type HttpFailure,
  HttpFailures,
  httpErrorCatalog,
  httpFailure,
  REQUEST_ID_HEADER,
  requestIdFor,
} from "../src/index.ts";

describe("defineErrorCatalog", () => {
  it("takes failure sets a caller names by the exported FailureSet type", () => {
    const sets: readonly FailureSet<HttpFailure>[] = [HttpFailures];
    const catalog = defineErrorCatalog(sets, HTTP_STATUS);
    expect(catalog.handles(httpFailure("conflict"))).toBe(true);
  });
});

describe("httpErrorCatalog", () => {
  it("answers every kind at its status", () => {
    expect(HTTP_STATUS).toEqual({
      unauthorized: 401,
      forbidden: 403,
      cross_origin_forbidden: 403,
      origin_not_allowed: 403,
      host_forbidden: 403,
      unsupported_content_type: 415,
      body_too_large: 413,
      bad_request: 400,
      malformed_json: 400,
      invalid_body: 400,
      rate_limited: 429,
      not_found: 404,
      conflict: 409,
      unavailable: 503,
      internal: 500,
    });
    for (const kind of HttpFailures.kinds) {
      const f =
        kind === "rate_limited"
          ? HttpFailures.make(kind, "m", { retryAfterSeconds: 1 })
          : HttpFailures.make(kind, "m", {});
      expect(httpErrorCatalog.response(f).status).toBe(HTTP_STATUS[kind]);
    }
  });

  it("answers JSON ErrorBody with no-store and the request id", async () => {
    const res = httpErrorCatalog.response(
      HttpFailures.make(
        "invalid_body",
        "name is required",
        { field: "name" },
        new Error("canary-x7Q"),
      ),
      { requestId: "req-1" },
    );
    expect(res.status).toBe(400);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get(REQUEST_ID_HEADER)).toBe("req-1");
    const text = await res.text();
    expect(text).not.toContain("canary-x7Q");
    expect(JSON.parse(text)).toEqual({
      error: "invalid_body",
      message: "name is required",
      requestId: "req-1",
      field: "name",
    });
  });

  it.each([
    [0.2, "1"],
    [1, "1"],
    [59.01, "60"],
  ])(
    "rate_limited %d s gives Retry-After %s and the same number in the body",
    async (s, header) => {
      const res = httpErrorCatalog.response(
        HttpFailures.make("rate_limited", "slow down", { retryAfterSeconds: s }),
      );
      expect(res.status).toBe(429);
      expect(res.headers.get("retry-after")).toBe(header);
      expect(await res.json()).toMatchObject({ retryAfterSeconds: Number(header) });
    },
  );
});

describe("defineErrorCatalog", () => {
  const AppFailures = defineFailures({ quota_exceeded: z.object({}) });
  type AppFailure = FailureOf<typeof AppFailures> | HttpFailure;
  const catalog = defineErrorCatalog<AppFailure>([HttpFailures, AppFailures], {
    ...HTTP_STATUS,
    quota_exceeded: 402,
  });

  it("maps an app kind next to the HTTP kinds", () => {
    expect(catalog.status(AppFailures.make("quota_exceeded", "over"))).toBe(402);
    expect(catalog.handles(AppFailures.make("quota_exceeded", "over"))).toBe(true);
    expect(catalog.handles({ kind: "other", message: "x" })).toBe(false);
    expect(catalog.handles(new Error("x"))).toBe(false);
    expect(catalog.handles(httpFailure("conflict"))).toBe(true);
  });

  it.each([
    ["rate_limited without retryAfterSeconds", { kind: "rate_limited", message: "m" }],
    ["invalid_body with a numeric field", { kind: "invalid_body", message: "m", field: 1 }],
    ["a kind without a message", { kind: "conflict" }],
  ])("does not handle %s", (_label, value) => {
    expect(httpErrorCatalog.handles(value)).toBe(false);
  });

  it.each([[99], [600], [200.5]])("refuses status %d", (status) => {
    expect(() => defineErrorCatalog(HttpFailures, { ...HTTP_STATUS, internal: status })).toThrow();
  });
});

const h = (id?: string): Headers =>
  new Headers(id === undefined ? {} : { [REQUEST_ID_HEADER]: id });

describe("requestIdFor", () => {
  it("keeps a well-formed id from a trusted peer", () => {
    expect(requestIdFor(h("abc-123.def:4_5"), true, seededRandom(1))).toBe("abc-123.def:4_5");
  });
  it.each([
    ["an untrusted peer", "abc-123", false],
    ["a tab", "abc\tx-evil: 1", true],
    ["an encoded CR LF", "abc%0d%0ax-evil", true],
    ["a non-ASCII id", "abc\u00e9", true],
    ["a space", "abc def", true],
    ["an oversized id", "a".repeat(129), true],
    ["an empty id", "", true],
    ["a quote", 'a"b', true],
  ])("mints a fresh id for %s", (_label, id, trusted) => {
    const got = requestIdFor(h(id), trusted, seededRandom(1));
    expect(got).not.toBe(id);
    expect(got).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });
  it("mints repeatably from the injected random", () => {
    expect(requestIdFor(h(), false, seededRandom(7))).toBe(
      requestIdFor(h(), false, seededRandom(7)),
    );
  });
});
