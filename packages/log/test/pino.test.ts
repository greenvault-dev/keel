import { describe, expect, it } from "vitest";
import { createLogger, logContext, withLogContext } from "../src/pino.ts";
import { createRedactor } from "../src/redact.ts";
import { memoryLogger } from "../src/testing/logger.ts";

// Credential-shaped fixtures are assembled at run time so the source holds no token-shaped literal.
const GHP = ["ghp", "abcdefghijklmnopqrstuvwxyz0123456789"].join("_");

function parseObject(line: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(line);
  if (typeof parsed !== "object" || parsed === null) throw new Error(`not an object: ${line}`);
  return Object.fromEntries(Object.entries(parsed));
}

function capture(o: Omit<Parameters<typeof createLogger>[0], "destination">) {
  const raw: string[] = [];
  const logger = createLogger({ ...o, destination: { write: (line) => void raw.push(line) } });
  const lines = () => raw.map(parseObject);
  return { logger, raw, lines };
}

describe("createLogger", () => {
  it("writes one JSON line per event with service, commit, level name and time", () => {
    const { logger, raw, lines } = capture({ service: "svc", commit: "abc123" });
    logger.info("started", { port: 8080 });
    expect(raw).toHaveLength(1);
    expect(raw[0]?.endsWith("\n")).toBe(true);
    expect(lines()[0]).toMatchObject({
      level: "info",
      service: "svc",
      commit: "abc123",
      event: "started",
      port: 8080,
    });
    expect(typeof lines()[0]?.["time"]).toBe("string");
    expect(lines()[0]).not.toHaveProperty("hostname");
  });

  it("writes the time of the given clock as an ISO string", () => {
    const at = Date.UTC(2026, 0, 2, 3, 4, 5, 678);
    const { logger, raw, lines } = capture({ service: "svc", clock: { now: () => at } });
    logger.info("tick", { time: "caller" });
    expect(lines()[0]).toMatchObject({ time: "2026-01-02T03:04:05.678Z", "field.time": "caller" });
    expect(
      raw[0]?.startsWith('{"level":"info","time":"2026-01-02T03:04:05.678Z","service":"svc"'),
    ).toBe(true);
  });

  it("writes the current ISO time without a clock", () => {
    const { logger, lines } = capture({ service: "svc" });
    const before = Date.now();
    logger.info("tick");
    const time = lines()[0]?.["time"];
    if (typeof time !== "string") throw new Error("no time");
    expect(time).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(new Date(time).getTime()).toBeGreaterThanOrEqual(before);
    expect(new Date(time).getTime()).toBeLessThanOrEqual(Date.now());
  });

  it("falls back to the system clock when the clock throws or gives no number of milliseconds", () => {
    const before = Date.now();
    for (const now of [
      () => Number.NaN,
      () => {
        throw new Error("broken");
      },
    ]) {
      const { logger, lines } = capture({ service: "svc", clock: { now } });
      logger.info("tick");
      const time = lines()[0]?.["time"];
      expect(new Date(String(time)).getTime()).toBeGreaterThanOrEqual(before);
    }
  });

  it("takes only a number from the clock: a Date or a date string gives the system time", () => {
    const before = Date.now();
    const asDate = capture({
      service: "svc",
      // @ts-expect-error a JavaScript caller's mistake: a Date instead of epoch milliseconds
      clock: { now: () => new Date(0) },
    });
    const asText = capture({
      service: "svc",
      // @ts-expect-error a JavaScript caller's mistake: a date string instead of epoch milliseconds
      clock: { now: () => "2020-01-01T00:00:00.000Z" },
    });
    for (const { logger, lines } of [asDate, asText]) {
      logger.info("tick");
      expect(new Date(String(lines()[0]?.["time"])).getTime()).toBeGreaterThanOrEqual(before);
    }
  });

  it("drops lines below the level, info by default", () => {
    const { logger, lines } = capture({ service: "svc" });
    logger.debug("hidden");
    logger.warn("shown");
    expect(lines().map((l) => l["event"])).toEqual(["shown"]);
    expect(lines()[0]).not.toHaveProperty("commit");
  });

  it("applies the credential shapes without a Redactor", () => {
    const { logger, raw } = capture({ service: "svc" });
    const token = GHP;
    logger.info("call", { header: `Bearer ${token}`, err: new Error(`bad ${token}`) });
    expect(raw.join("")).not.toContain(token);
  });

  it("writes each reserved name once, so a field cannot override the line's own", () => {
    const { logger, raw, lines } = capture({ service: "svc", commit: "c1" });
    withLogContext({ service: "ctx" }, () =>
      logger.info("real", { level: "debug", event: "fake", time: "t", commit: "c2" }),
    );
    for (const key of ["level", "time", "service", "commit", "event"]) {
      expect(raw[0]?.split(`"${key}":`)).toHaveLength(2);
    }
    expect(lines()[0]).toMatchObject({
      level: "info",
      service: "svc",
      commit: "c1",
      event: "real",
      "field.service": "ctx",
      "field.level": "debug",
    });
  });

  it("redacts context fields with the logger's Redactor", () => {
    const redact = createRedactor({ exact: () => ["context-secret-value"] });
    const { logger, raw } = capture({ service: "svc", redact });
    withLogContext({ user: "context-secret-value" }, () => logger.info("x"));
    expect(raw.join("")).not.toContain("context-secret-value");
  });
});

describe("withLogContext", () => {
  it("binds fields to every line inside, across an await", async () => {
    const { logger, lines } = capture({ service: "svc" });
    await withLogContext({ requestId: "r1" }, async () => {
      logger.info("before");
      await Promise.resolve();
      await new Promise<void>((resolve) => setImmediate(resolve));
      logger.child({ step: 2 }).info("after");
    });
    logger.info("outside");
    expect(lines().map((l) => [l["event"], l["requestId"]])).toEqual([
      ["before", "r1"],
      ["after", "r1"],
      ["outside", undefined],
    ]);
    expect(lines()[1]?.["step"]).toBe(2);
  });

  it("merges nested contexts, inner winning, and keeps concurrent runs apart", async () => {
    const seen: unknown[] = [];
    await Promise.all(
      ["a", "b"].map((id) =>
        withLogContext({ jobId: id, phase: "outer" }, async () => {
          await Promise.resolve();
          withLogContext({ phase: "inner" }, () => seen.push({ ...logContext() }));
        }),
      ),
    );
    expect(seen).toEqual([
      { jobId: "a", phase: "inner" },
      { jobId: "b", phase: "inner" },
    ]);
    expect(logContext()).toEqual({});
  });

  it("returns what fn returns", () => {
    expect(withLogContext({ a: 1 }, () => 42)).toBe(42);
  });

  it("shows context on memoryLogger lines when given logContext", () => {
    const logger = memoryLogger({ context: logContext });
    withLogContext({ requestId: "r1" }, () => logger.info("x", { a: 1 }));
    expect(logger.lines).toEqual([{ requestId: "r1", a: 1, level: "info", event: "x" }]);
  });

  it("lets a call's fields win over context", () => {
    const { logger, lines } = capture({ service: "svc" });
    withLogContext({ requestId: "ctx" }, () => logger.info("x", { requestId: "call" }));
    expect(lines()[0]?.["requestId"]).toBe("call");
  });
});
