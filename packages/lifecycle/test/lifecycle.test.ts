import { fakeClock } from "@keel-kit/base/testing/clock";
import { memoryLogger } from "@keel-kit/log/testing/logger";
import { isInvariantError } from "@keel-kit/result";
import { describe, expect, it } from "vitest";
import {
  createLifecycle,
  type HealthReport,
  healthReportSchema,
  healthResponse,
  isReady,
  type LifecycleOptions,
} from "../src/index.ts";
import { fakeProcess } from "../src/testing/process.ts";

const build = { version: "1", commit: "c" };

function make(o?: Partial<LifecycleOptions>) {
  const clock = fakeClock();
  const logger = memoryLogger();
  const l = createLifecycle({ build, clock, logger, drainDelayMs: 100, deadlineMs: 1_000, ...o });
  return { l, clock, logger };
}

const throwsInvariant = (fn: () => unknown): void => {
  let thrown: unknown;
  try {
    fn();
  } catch (e) {
    thrown = e;
  }
  expect(isInvariantError(thrown)).toBe(true);
};

describe("createLifecycle", () => {
  it.each([
    ["a negative drain delay", { drainDelayMs: -1 }],
    ["a zero deadline", { deadlineMs: 0 }],
    ["an infinite deadline", { deadlineMs: Number.POSITIVE_INFINITY }],
    ["a NaN status timeout", { statusTimeoutMs: Number.NaN }],
  ])("refuses %s", (_, o) => {
    throwsInvariant(() => make(o));
  });

  it("refuses a component or a hook registered twice, and a second signal install", () => {
    const { l } = make();
    l.register({ name: "db", gatesReadiness: true, status: () => "ok" });
    throwsInvariant(() => l.register({ name: "db", gatesReadiness: false, status: () => "ok" }));
    l.onShutdown("flush", "outbox", () => {});
    throwsInvariant(() => l.onShutdown("flush", "outbox", () => {}));
    l.onShutdown("close-resources", "outbox", () => {});
    l.installSignalHandlers(fakeProcess());
    throwsInvariant(() => l.installSignalHandlers(fakeProcess()));
  });

  it("refuses a task with a bad interval", () => {
    const { l } = make();
    throwsInvariant(() => l.every({ name: "t", intervalMs: 0, run: () => Promise.resolve() }));
  });

  it("never runs a hook added after its phase has begun", async () => {
    const { l, clock, logger } = make();
    let late = false;
    l.onShutdown("flush", "adds-late", () => {
      l.onShutdown("unready", "late", () => {
        late = true;
      });
    });
    const outcome = l.shutdown("test");
    await clock.advance(1_100);
    expect((await outcome).ok).toBe(true);
    expect(late).toBe(false);
    expect(logger.lines.some((x) => x.event === "lifecycle.hook_too_late")).toBe(true);
  });

  it("bounds the wait for a task that ignores its signal by the deadline", async () => {
    const { l, clock } = make();
    l.every({
      name: "stubborn",
      intervalMs: 10,
      immediate: true,
      run: () => new Promise(() => {}),
    });
    const outcome = l.shutdown("test");
    await clock.advance(1_100);
    const r = await outcome;
    expect(r.ok ? undefined : r.error).toMatchObject({
      kind: "deadline_exceeded",
      phase: "unready",
    });
  });

  it("answers readiness with its status and a JSON body that no cache keeps", async () => {
    const { l } = make();
    const ready = await l.readiness();
    expect(ready.headers.get("cache-control")).toBe("no-store");
    expect(await ready.json()).toStrictEqual({ status: "ok", ready: true });
    void l.shutdown("test");
    expect(await (await l.readiness()).json()).toStrictEqual({ status: "draining", ready: false });
  });

  it("writes a report the wire schema accepts", async () => {
    const { l } = make();
    l.register({ name: "a", gatesReadiness: true, status: () => "ok", detail: () => ({ n: 1 }) });
    l.register({ name: "b", gatesReadiness: false, status: () => "failed" });
    const report = await l.health();
    expect(healthReportSchema.parse(JSON.parse(JSON.stringify(report)))).toStrictEqual(report);
  });

  it("reads a report from a newer server: fields it does not know are dropped", () => {
    const wire = {
      status: "ok",
      version: "1",
      commit: "c",
      startedAt: "2026-01-01T00:00:00.000Z",
      uptimeMs: 5,
      components: { a: { status: "ok", gatesReadiness: true, latencyMs: 2 } },
    };
    expect(healthReportSchema.parse(wire)).toStrictEqual({
      status: "ok",
      version: "1",
      commit: "c",
      startedAt: "2026-01-01T00:00:00.000Z",
      components: { a: { status: "ok", gatesReadiness: true } },
    });
  });
});

const report = (
  status: HealthReport["status"],
  gates: boolean,
  c: "ok" | "failed",
): HealthReport => ({
  status,
  version: "1",
  commit: "c",
  startedAt: "2026-01-01T00:00:00.000Z",
  components: { x: { status: c, gatesReadiness: gates } },
});
describe("isReady and healthResponse", () => {
  it.each([
    ["ok", report("ok", true, "ok"), 200],
    ["a failed gating component", report("degraded", true, "failed"), 503],
    ["a failed non-gating component", report("degraded", false, "failed"), 200],
    ["draining", report("draining", true, "ok"), 503],
  ] as const)("%s", async (_, r, status) => {
    expect(isReady(r)).toBe(status === 200);
    const res = healthResponse(r);
    expect(res.status).toBe(status);
    expect(await res.json()).toStrictEqual(r);
  });
});
