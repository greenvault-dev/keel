import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { noopLogger } from "../src/index.ts";
import {
  CREDENTIAL_SHAPES,
  createRedactor,
  isSecretName,
  REDACTED,
  redactHeaders,
  redactUrl,
  serializeError,
} from "../src/redact.ts";

// Credential-shaped fixtures are assembled at run time so the source holds no token-shaped literal.
const GHP = ["ghp", "abcdefghijklmnopqrstuvwxyz0123456789"].join("_");
const GHS = ["ghs", "abcdefghijklmnopqrstuvwxyz0123456789"].join("_");
const AKIA = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
const ALNUM36 = "abcdefghijklmnopqrstuvwxyz0123456789";
const GITHUB_PAT = ["github", "pat", "11ABCDEFG0123456789", ALNUM36].join("_");
const NPM = ["npm", ALNUM36].join("_");
const SLACK = ["xoxb", "1234567890", "abcdefghijKLMN"].join("-");
const GLUED_SK = ["key_sk", "ant", "api03", "abcdefghijklmnopqrstuvwxyz"].join("-");
const JWT_PART = (rest: string): string => ["eyJ", rest].join("");
const JWT = [JWT_PART("hbGciOiJIUzI1NiJ9"), JWT_PART("zdWIiOiIxMjMifQ"), "sig_nature-1"].join(".");

const R = REDACTED;
const shapes = createRedactor();

describe("credential shapes", () => {
  it.each([
    ["bearer", "Authorization: Bearer abc.DEF-123_456~+/=xyz", `Authorization: ${R}`],
    ["bearer", "authorization: bearer abc.def-123_456xyz", `authorization: ${R}`],
    ["jwt", `jwt ${JWT} ok`, `jwt ${R} ok`],
    ["github-token", `x ${GHP} y`, `x ${R} y`],
    ["github-token", `x ${GHS} y`, `x ${R} y`],
    ["github-fine-grained-token", `x ${GITHUB_PAT} y`, `x ${R} y`],
    ["npm-token", `x ${NPM} y`, `x ${R} y`],
    ["slack-token", `x ${SLACK} y`, `x ${R} y`],
    ["sk-key", "key sk-proj-AbC_dEf-1234567890xyz end", `key ${R} end`],
    ["sk-key", `t ${GLUED_SK} end`, `t key_${R} end`],
    ["aws-access-key-id", `id ${AKIA}.`, `id ${R}.`],
    ["secret-assignment", "api_key=abcd1234efgh5678 next", `api_key=${R} next`],
    ["secret-assignment", "aws_access_key=abcd1234efgh5678 next", `aws_access_key=${R} next`],
    ["secret-assignment", "passwd=correct-horse-battery next", `passwd=${R} next`],
    ["secret-assignment", `PASSWORD = "pa55word-long-1" and`, `PASSWORD = "${R}" and`],
    ["secret-assignment", `{"client_secret": "s3cr3t-value-123"}`, `{"client_secret": "${R}"}`],
    ["secret-assignment", "accessToken=abcdefghijklmnop next", `accessToken=${R} next`],
    ["secret-assignment", `{"accessToken": "abcdefghijklmnop"}`, `{"accessToken": "${R}"}`],
    ["secret-assignment", "clientSecret=abcdefghijklmnop", `clientSecret=${R}`],
    ["secret-assignment", "dbPassword=abcdefghijklmnop", `dbPassword=${R}`],
    ["secret-assignment", "SECRET_KEY=abcdefghijklmnop", `SECRET_KEY=${R}`],
    ["secret-assignment", "PRIVATE_KEY=abcdefghijklmnop", `PRIVATE_KEY=${R}`],
    [
      "secret-assignment",
      "https://x.test/?access_token=zzzzzzzzzzzzzz&b=1",
      `https://x.test/?access_token=${R}&b=1`,
    ],
  ])("redacts a %s: %s", (name, input, expected) => {
    expect(CREDENTIAL_SHAPES.some((s) => s.name === name && s.pattern.test(input))).toBe(true);
    expect(shapes.text(input)).toBe(expected);
  });

  it.each([
    "The keyboard has 3 keys; token count is 5. Bearer of news.",
    "monkey=abcdefghijklmnop",
    "token=abc123",
    "max_tokens: 4096",
    "maxTokens=123456789012345",
    "tokenizer=abcdefghijklmnop",
    "risk-assessment-framework-long",
  ])("leaves ordinary text alone: %s", (text) => {
    expect(shapes.text(text)).toBe(text);
  });

  it("is idempotent", () => {
    const r = createRedactor({ exact: () => ["zz"] });
    const once = r.text("sk-ant-oat01-AbCdEf1234567890 api_key=zz");
    expect(r.text(once)).toBe(once);
  });
});

describe("exact values", () => {
  it("replaces every occurrence literally and ignores empty values", () => {
    const r = createRedactor({ exact: () => ["", "x+y", "hunter2hunter2"] });
    expect(r.text("x.y x+y hunter2hunter2 hunter2hunter2")).toBe(`x.y ${R} ${R} ${R}`);
  });

  it("replaces the longest value first when one contains another", () => {
    const r = createRedactor({ exact: () => ["abcdefgh", "abcdefgh12345678"] });
    expect(r.text("abcdefgh12345678 abcdefgh")).toBe(`${R} ${R}`);
  });

  it("reads the source on every call", () => {
    const values: string[] = [];
    const r = createRedactor({ exact: () => values });
    values.push("late-value");
    expect(r.text("a late-value")).toBe(`a ${R}`);
  });
});

describe("value", () => {
  it("redacts nested strings and secret-named fields without changing the input", () => {
    const input = {
      note: "Bearer abcdefgh12345678",
      apiKey: "short",
      headers: { authorization: "Basic abc" },
      maxTokens: 4096,
      isSecret: true,
      list: [GHP],
      when: new Date(0),
    };
    const copy = structuredClone(input);
    expect(shapes.value(input)).toEqual({
      note: R,
      apiKey: R,
      headers: { authorization: R },
      maxTokens: 4096,
      isSecret: true,
      list: [R],
      when: "1970-01-01T00:00:00.000Z",
    });
    expect(input).toEqual(copy);
  });

  it("serialises errors and marks cycles", () => {
    const a: Record<string, unknown> = { name: "a" };
    a["self"] = a;
    expect(shapes.value({ a, err: new RangeError("too far") })).toMatchObject({
      a: { name: "a", self: "[circular]" },
      err: { type: "RangeError", message: "too far" },
    });
  });

  it("redacts an exact secret used as a field name, at any depth", () => {
    const r = createRedactor({ exact: () => ["topsecretvalue99"] });
    expect(r.value({ topsecretvalue99: 1, nested: { topsecretvalue99: "x" } })).toEqual({
      [R]: 1,
      nested: { [R]: "x" },
    });
  });

  it("matches pass only as its own part of a name", () => {
    expect(
      shapes.value({
        bypass: "cache",
        compass: "north",
        pass: "a",
        db_pass: "b",
        dbPass: "c",
        SECRET_KEY: "d",
      }),
    ).toEqual({ bypass: "cache", compass: "north", pass: R, db_pass: R, dbPass: R, SECRET_KEY: R });
  });

  it("never throws: deep nesting, throwing getters and an own __proto__ key", () => {
    let deep: Record<string, unknown> = { end: true };
    for (let i = 0; i < 20_000; i++) deep = { next: deep };
    expect(JSON.stringify(shapes.value(deep))).toContain('"[depth]"');

    const getter = Object.defineProperty({ ok: 1 }, "bad", {
      enumerable: true,
      get() {
        throw new Error("boom");
      },
    });
    expect(shapes.value(getter)).toEqual({ ok: 1, bad: "[unreadable]" });

    const parsed: unknown = JSON.parse('{"__proto__":{"leak":"x"},"a":1}');
    expect(JSON.stringify(shapes.value(parsed))).toBe('{"__proto__":{"leak":"x"},"a":1}');
  });

  it("takes a custom key rule", () => {
    const r = createRedactor({ keys: /^ssn$/g });
    expect(r.value({ ssn: "1", other: "2", token: "3" })).toEqual({
      ssn: R,
      other: "2",
      token: "3",
    });
    expect(r.value({ ssn: "1" })).toEqual({ ssn: R });
  });
});

describe("serializeError", () => {
  it("never throws on a throwing property or a hostile proxy", () => {
    const e = Object.defineProperty(new Error("kept"), "stack", {
      get() {
        throw new Error("stack");
      },
    });
    expect(serializeError(e)).toEqual({ type: "Error", message: "kept" });
    const hostile = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error("proto");
        },
      },
    );
    expect(() => serializeError(hostile)).not.toThrow();
  });

  it("keeps type, message, code and stack", () => {
    const e = Object.assign(new Error("nope"), { code: "ENOENT" });
    expect(serializeError(e)).toMatchObject({ type: "Error", message: "nope", code: "ENOENT" });
    expect(serializeError(e).stack).toContain("nope");
  });

  it("redacts the name and code as well as message and stack", () => {
    const r = createRedactor({ exact: () => ["topsecretvalue123"] });
    const e = Object.assign(new Error("x"), {
      name: "E topsecretvalue123",
      code: "topsecretvalue123",
    });
    expect(serializeError(e, r)).toMatchObject({ type: `E ${R}`, code: R });
    expect(r.value({ err: e })).toMatchObject({ err: { type: `E ${R}`, code: R } });
  });

  it("applies the key rule to a thrown plain object", () => {
    expect(serializeError({ password: "hunter2", user: "a" })).toEqual({
      type: "object",
      message: `{"password":"${R}","user":"a"}`,
    });
  });

  it("describes non-errors", () => {
    expect(serializeError("plain")).toEqual({ type: "string", message: "plain" });
    expect(serializeError(null)).toEqual({ type: "null", message: "null" });
    expect(serializeError({ a: 1 })).toEqual({ type: "object", message: '{"a":1}' });
  });

  it("redacts before truncating, so a cut never leaves part of a secret", () => {
    const secret = "s".repeat(40);
    const r = createRedactor({ exact: () => [secret] });
    const message = `${"x".repeat(1990)}${secret}`;
    const out = serializeError(new Error(message), r);
    expect(out.message.length).toBeLessThanOrEqual(2001);
    expect(out.message).not.toContain("ssssssssss");
    expect(out.message.startsWith("x".repeat(1990))).toBe(true);
  });
});

describe("serializeError causes", () => {
  it("follows the cause chain and redacts every level", () => {
    const r = createRedactor({ exact: () => ["topsecretvalue123"] });
    const root = Object.assign(new TypeError("connect ECONNREFUSED topsecretvalue123"), {
      code: "ECONNREFUSED",
    });
    const out = serializeError(new Error("fetch failed", { cause: root }), r);
    expect(out).toMatchObject({
      type: "Error",
      message: "fetch failed",
      cause: { type: "TypeError", message: `connect ECONNREFUSED ${R}`, code: "ECONNREFUSED" },
    });
    expect(JSON.stringify(out)).not.toContain("topsecretvalue123");
  });

  it("writes a non-error cause like a thrown non-error", () => {
    expect(serializeError(new Error("x", { cause: { password: "hunter2" } }))).toMatchObject({
      cause: { type: "object", message: `{"password":"${R}"}` },
    });
    expect(serializeError(new Error("x", { cause: "why" })).cause).toEqual({
      type: "string",
      message: "why",
    });
    expect(serializeError(new Error("x")).cause).toBeUndefined();
  });

  it.each([
    ["one level", 1, ["Error"]],
    ["five levels", 5, ["Error", "Error", "Error", "Error", "Error"]],
    ["six levels", 6, ["Error", "Error", "Error", "Error", "Error", "[depth]"]],
  ])("stops the chain after five causes: %s", (_label, levels, expected) => {
    let err = new Error("bottom");
    for (let i = 0; i < levels; i++) err = new Error(`level ${i}`, { cause: err });
    const types: string[] = [];
    let at: unknown = serializeError(err).cause;
    while (at !== undefined) {
      if (typeof at === "string") {
        types.push(at);
        break;
      }
      types.push(Reflect.get(Object(at), "type"));
      at = Reflect.get(Object(at), "cause");
    }
    expect(types).toEqual(expected);
  });

  it("marks a cause that is already being written", () => {
    const a = new Error("a");
    const b = new Error("b", { cause: a });
    Object.defineProperty(a, "cause", { value: b });
    expect(serializeError(a)).toMatchObject({ cause: { message: "b", cause: "[circular]" } });
    const self = new Error("self");
    Object.defineProperty(self, "cause", { value: { inner: self } });
    expect(serializeError(self).cause).toEqual({
      type: "object",
      message: '{"inner":"[circular]"}',
    });
  });

  it("writes the first ten errors of an AggregateError, with a bound on all nested errors", () => {
    const many = Array.from({ length: 12 }, (_, i) => new RangeError(`e${i}`));
    const out = serializeError(new AggregateError(many, "all failed"));
    expect(out.errors).toHaveLength(10);
    expect(out.errors?.[0]).toMatchObject({ type: "RangeError", message: "e0" });

    const wide = new AggregateError(
      Array.from({ length: 10 }, () => new AggregateError(many, "inner")),
      "outer",
    );
    const written = JSON.stringify(serializeError(wide)).match(/"type":/g)?.length ?? 0;
    expect(written).toBe(26);
    expect(JSON.stringify(serializeError(wide))).toContain('"[depth]"');
  });

  it("never throws on a cause whose read throws", () => {
    const e = Object.defineProperty(new Error("kept"), "cause", {
      get() {
        throw new Error("cause");
      },
    });
    expect(serializeError(e)).toMatchObject({ type: "Error", message: "kept" });
  });
});

describe("value of values JSON would lose", () => {
  it("writes bigint, non-finite numbers, -0, symbols and functions as defined", () => {
    expect(
      shapes.value({
        big: 2n ** 64n + 1n,
        nan: Number.NaN,
        inf: Number.POSITIVE_INFINITY,
        negInf: Number.NEGATIVE_INFINITY,
        negZero: -0,
        sym: Symbol("tag"),
        fn: () => 1,
        gone: undefined,
        list: [undefined, 1],
      }),
    ).toStrictEqual({
      big: "18446744073709551617",
      nan: "NaN",
      inf: "Infinity",
      negInf: "-Infinity",
      negZero: 0,
      sym: "Symbol(tag)",
      fn: "[function]",
      list: [null, 1],
    });
  });

  it("writes Headers as redactHeaders does, with this redactor's exact values", () => {
    const r = createRedactor({ exact: () => ["topsecretvalue123"] });
    const h = new Headers({ Authorization: "Basic abc", Accept: "text/topsecretvalue123" });
    expect(r.value({ h })).toEqual({ h: { authorization: R, accept: `text/${R}` } });
  });

  it("writes a Map as a record with the key rule applied, and a Set as an array", () => {
    const key = { id: 1 };
    expect(
      shapes.value({
        map: new Map<unknown, unknown>([
          ["k", "v"],
          ["token", "abc"],
          [7, new Set([1, 2])],
          [key, "obj"],
        ]),
        set: new Set(["a", GHP]),
      }),
    ).toEqual({
      map: { k: "v", token: R, "7": [1, 2], "[object Object]": "obj" },
      set: ["a", R],
    });
  });

  it("writes a Map and a Set from another realm like one from this realm", () => {
    const vmMap: unknown = runInNewContext("new Map([['k', 'v'], ['token', 'abc']])");
    const vmSet: unknown = runInNewContext("new Set([1, 'a'])");
    expect(shapes.value({ vmMap, vmSet })).toEqual({
      vmMap: { k: "v", token: R },
      vmSet: [1, "a"],
    });
  });

  it("does not take an object that only claims a Map or Set tag for one", () => {
    const fake = { [Symbol.toStringTag]: "Map", k: "v" };
    expect(shapes.value({ fake })).toEqual({ fake: { k: "v" } });
  });

  it("unwraps boxed primitives and names objects that have no fields", () => {
    class Opaque {
      readonly #hidden = 1;
      get hidden(): number {
        return this.#hidden;
      }
    }
    expect(
      shapes.value({
        n: Object(5),
        s: Object("x"),
        b: Object(2n),
        re: /a+b/g,
        weak: new WeakMap(),
        opaque: new Opaque(),
        plain: {},
        bare: Object.create(null),
      }),
    ).toEqual({
      n: 5,
      s: "x",
      b: "2",
      re: "/a+b/g",
      weak: "[WeakMap]",
      opaque: "[Opaque]",
      plain: {},
      bare: {},
    });
  });
});

describe("redactUrl", () => {
  it.each([
    ["https://user:pass@example.com:8443/a/b?token=x#frag", "https://example.com:8443/a/b"],
    ["http://example.test", "http://example.test/"],
    ["/relative/path?q=1#x", "/relative/path"],
    [`https://example.test/reset/${GHP}`, `https://example.test/reset/${R}`],
    ["//user:s3cret@example.com/p?x=1", "//example.com/p"],
    [" //u:p@h/x", " //h/x"],
    ["\t//u:p@h/x", "\t//h/x"],
    ["http://u:p@ss@exa mple.com/x", "http://exa mple.com/x"],
    ["mailto:x@y.z?s=1", "mailto:x@y.z"],
    ["data:text/plain,abc", "data:text/plain,abc"],
    ["file:///etc/x?q", "file:///etc/x"],
  ])("%s", (input, expected) => {
    expect(redactUrl(input)).toBe(expected);
  });
});

describe("redactHeaders", () => {
  it("replaces credential headers in a Headers object", () => {
    const h = new Headers({
      Cookie: "a=1",
      "Set-Cookie": "b=2",
      Authorization: "Basic abc",
      "Proxy-Authorization": "Basic def",
      "X-Api-Key": "k",
      "X-Auth-Token": "t",
      Accept: "text/html",
    });
    expect(redactHeaders(h)).toEqual({
      cookie: R,
      "set-cookie": R,
      authorization: R,
      "proxy-authorization": R,
      "x-api-key": R,
      "x-auth-token": R,
      accept: "text/html",
    });
  });

  it("keeps the names of a record and applies shapes to other values", () => {
    expect(
      redactHeaders({ Authorization: "x", Referer: "https://a.test/?api_key=abcd1234efgh5678" }),
    ).toEqual({ Authorization: R, Referer: `https://a.test/?api_key=${R}` });
  });
});

describe("noopLogger", () => {
  it("accepts every call and returns itself as a child", () => {
    noopLogger.error("x", { err: new Error("y") });
    expect(noopLogger.child({ a: 1 })).toBe(noopLogger);
  });
});

describe("isSecretName", () => {
  it.each([
    ["password", true],
    ["DB_PASSWORD", true],
    ["db_pass", true],
    ["dbPass", true],
    ["apiKey", true],
    ["api-key", true],
    ["accessToken", true],
    ["authorization", true],
    ["credentials", true],
    ["bypass", false],
    ["passage", false],
    ["user", false],
    ["tokenizer", false],
  ])("%s: %s", (name, expected) => {
    expect(isSecretName(name)).toBe(expected);
  });

  it("agrees with the default key rule of value()", () => {
    const r = createRedactor();
    for (const name of ["password", "dbPass", "token", "bypass", "user", "cookie"]) {
      const out: unknown = r.value({ [name]: "x" });
      expect(Reflect.get(Object(out), name) === REDACTED).toBe(isSecretName(name));
    }
  });
});
