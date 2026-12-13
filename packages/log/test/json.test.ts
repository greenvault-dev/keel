import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { logContext, withLogContext } from "../src/context.ts";
import { LEVELS } from "../src/index.ts";
import { createJsonLogger, type JsonLoggerOptions } from "../src/json.ts";
import * as pinoEntry from "../src/pino.ts";
import { createRedactor } from "../src/redact.ts";
import { describeLoggerConformance, type LogLine } from "../src/testing.ts";

function parseLine(line: string): LogLine {
  const parsed: unknown = JSON.parse(line);
  if (!isLine(parsed)) throw new Error(`not a log line: ${line}`);
  return parsed;
}

function isLine(v: unknown): v is LogLine {
  if (typeof v !== "object" || v === null) return false;
  const level: unknown = Reflect.get(v, "level");
  return typeof Reflect.get(v, "event") === "string" && LEVELS.some((l) => l === level);
}

function capture(o: Omit<JsonLoggerOptions, "destination">) {
  const raw: string[] = [];
  const logger = createJsonLogger({ ...o, destination: { write: (line) => void raw.push(line) } });
  return { logger, raw, lines: () => raw.map(parseLine) };
}

describeLoggerConformance(
  () => (o) => {
    const { logger, lines } = capture({ service: "contract", level: "debug", ...o });
    return { logger, lines };
  },
  vitestApi,
  { label: "createJsonLogger" },
);

describe("createJsonLogger", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("writes byte for byte the line the pino adapter writes", () => {
    const at = Date.UTC(2026, 0, 2, 3, 4, 5, 678);
    const clock = { now: () => at };
    const redact = createRedactor({ exact: () => ["exact-secret-value-0123"] });
    const json = capture({ service: "svc", commit: "abc123", clock, redact, level: "debug" });
    const pinoRaw: string[] = [];
    const pino = pinoEntry.createLogger({
      service: "svc",
      commit: "abc123",
      clock,
      redact,
      level: "debug",
      destination: { write: (line) => void pinoRaw.push(line) },
    });
    // One error for both loggers, so the stack is the same.
    const err = new Error("exact-secret-value-0123 broke", { cause: "down" });
    const write = (logger: typeof pino): void =>
      withLogContext({ requestId: "r1" }, () => {
        const jobs = logger.child({ component: "jobs", event: "binding" });
        jobs.debug("job.started", { jobId: "j1", big: 2n ** 64n, gone: undefined });
        jobs.error("job.failed", {
          err,
          nested: { password: "hunter2-hunter2" },
          tags: new Set(["a"]),
        });
      });
    write(pino);
    write(json.logger);
    // pino reads the context itself; the JSON logger only through its `context` option.
    const withContext = capture({
      service: "svc",
      commit: "abc123",
      clock,
      redact,
      level: "debug",
      context: logContext,
    });
    write(withContext.logger);
    expect(withContext.raw).toEqual(pinoRaw);
    expect(json.lines()[0]).not.toHaveProperty("requestId");
    expect(json.raw[0]?.endsWith("\n")).toBe(true);
  });

  it("drops lines below the level, info by default", () => {
    const { logger, lines } = capture({ service: "svc" });
    logger.debug("hidden");
    logger.info("shown");
    const warnOnly = capture({ service: "svc", level: "warn" });
    warnOnly.logger.info("hidden");
    warnOnly.logger.error("shown");
    expect(lines().map((l) => l.event)).toEqual(["shown"]);
    expect(warnOnly.lines().map((l) => l.event)).toEqual(["shown"]);
  });

  it("refuses a level that is not one of the four", () => {
    // A caller without types can pass any string.
    const options: JsonLoggerOptions = { service: "svc" };
    Object.defineProperty(options, "level", { value: "trace", enumerable: true });
    expect(() => createJsonLogger(options)).toThrow(
      /level must be one of debug, info, warn, error, not trace/,
    );
  });

  it("writes to console.log without a destination, one line per event", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    createJsonLogger({ service: "svc" }).info("started", { port: 8080 });
    expect(log).toHaveBeenCalledTimes(1);
    const [printed] = log.mock.calls[0] ?? [];
    if (typeof printed !== "string") throw new Error("console.log got no string");
    expect(printed.endsWith("\n")).toBe(false);
    expect(parseLine(printed)).toMatchObject({
      level: "info",
      service: "svc",
      event: "started",
      port: 8080,
    });
  });

  it("writes the system time without a clock", () => {
    const { logger, lines } = capture({ service: "svc" });
    const before = Date.now();
    logger.info("tick");
    const time = lines()[0]?.["time"];
    if (typeof time !== "string") throw new Error("no time");
    expect(new Date(time).getTime()).toBeGreaterThanOrEqual(before);
    expect(new Date(time).getTime()).toBeLessThanOrEqual(Date.now());
  });
});

describe("./context", () => {
  it("is the context ./pino re-exports, so either import binds the same fields", () => {
    expect(pinoEntry.withLogContext).toBe(withLogContext);
    expect(pinoEntry.logContext).toBe(logContext);
  });
});
