// lifecycle/testing (neutral): lifecycleContract runs against any Lifecycle with fakeProcess and base's
// fake clock; processContract against every ProcessSurface, the real one and fakeProcess alike.

import { sleep } from "@keel-kit/base";
import { type FakeClock, fakeClock } from "@keel-kit/base/testing/clock";
import {
  type CaseContext,
  type Contract,
  defineContract,
  type RunOptions,
  runContract,
  type TestApi,
} from "@keel-kit/contract-kit";
import { type LogLine, memoryLogger } from "@keel-kit/log/testing/logger";
import type { Result } from "@keel-kit/result";
import type { Component, ComponentStatus } from "./health.ts";
import type { Lifecycle, LifecycleOptions } from "./lifecycle.ts";
import { type FakeProcess, fakeProcess } from "./testing/process.ts";
import type { ProcessHarness, ProcessScenario } from "./testing/scenario.ts";
import { SHUTDOWN_PHASES, type ShutdownFailure, type ShutdownPhase } from "./vocabulary.ts";

export {
  armScenario,
  fakeProcessHarness,
  type ProcessHarness,
  type ProcessOutcome,
  type ProcessScenario,
} from "./testing/scenario.ts";

type Make<S> = () => S | Promise<S>;

// ---- lifecycleContract ----

/** What lifecycleContract runs against: a function that builds a Lifecycle, as createLifecycle does. */
export type LifecycleFactory = (o: LifecycleOptions) => Lifecycle;

const DRAIN_MS = 1_000;
const DEADLINE_MS = 5_000;
const STATUS_TIMEOUT_MS = 500;
const START = Date.UTC(2026, 0, 2, 3, 4, 5);
const BUILD = { version: "1.2.3", commit: "0123abc" } as const;

interface Rig {
  readonly l: Lifecycle;
  readonly clock: FakeClock;
  readonly proc: FakeProcess;
  readonly lines: () => ReadonlyArray<LogLine>;
}

function rig(
  factory: LifecycleFactory,
  o?: Pick<LifecycleOptions, "drainDelayMs" | "deadlineMs">,
): Rig {
  const clock = fakeClock({ now: START });
  const logger = memoryLogger();
  const l = factory({
    build: { ...BUILD },
    clock,
    logger,
    drainDelayMs: DRAIN_MS,
    deadlineMs: DEADLINE_MS,
    statusTimeoutMs: STATUS_TIMEOUT_MS,
    ...o,
  });
  return { l, clock, proc: fakeProcess(), lines: () => logger.lines };
}

/** Starts a shutdown and moves the clock through the drain delay and the deadline. */
async function shutDown(r: Rig, reason = "test"): Promise<Result<void, ShutdownFailure>> {
  const outcome = r.l.shutdown(reason);
  await r.clock.advance(DRAIN_MS + DEADLINE_MS);
  return outcome;
}

const component = (
  name: string,
  status: () => ComponentStatus | Promise<ComponentStatus>,
  gatesReadiness = true,
): Component => ({ name, gatesReadiness, status });

const never = (): Promise<never> => new Promise(() => {});

/** A promise the fake clock settles after ms (base's sleep, without a signal it cannot fail). */
const after = async (clock: FakeClock, ms: number): Promise<void> => {
  await sleep(ms, { clock });
};

const check = (ctx: CaseContext, cond: boolean, label: string): void =>
  ctx.equal(cond, true, label);

export const lifecycleContract: Contract<LifecycleFactory> = defineContract<LifecycleFactory>(
  "lifecycle",
  [
    {
      name: "the phases run in order, after the drain delay",
      async run(factory, ctx) {
        const r = rig(factory);
        const seen: { phase: ShutdownPhase; at: number }[] = [];
        for (const phase of SHUTDOWN_PHASES.toReversed())
          r.l.onShutdown(phase, `${phase}-hook`, () => {
            seen.push({ phase, at: r.clock.now() });
          });
        ctx.equal(await shutDown(r), { ok: true, value: undefined }, "outcome");
        ctx.equal(
          seen.map((s) => s.phase),
          [...SHUTDOWN_PHASES],
          "order",
        );
        check(
          ctx,
          seen.every((s) => s.at >= START + DRAIN_MS),
          "after the drain delay",
        );
      },
    },
    {
      name: "the deadline starts after the drain delay",
      async run(factory, ctx) {
        const deadlineMs = 500;
        const r = rig(factory, { drainDelayMs: deadlineMs * 4, deadlineMs });
        let flushed = false;
        r.l.onShutdown("flush", "f", async () => {
          await after(r.clock, deadlineMs / 2);
          flushed = true;
        });
        const outcome = r.l.shutdown("test");
        await r.clock.advance(deadlineMs * 4 + deadlineMs);
        ctx.equal(await outcome, { ok: true, value: undefined }, "outcome");
        ctx.equal(flushed, true, "flushed");
      },
    },
    {
      name: "the hooks of one phase start together",
      async run(factory, ctx) {
        const r = rig(factory);
        let aDone = false;
        let bStartedWhileA: boolean | undefined;
        r.l.onShutdown("flush", "a", async () => {
          await after(r.clock, 100);
          aDone = true;
        });
        r.l.onShutdown("flush", "b", () => {
          bStartedWhileA = !aDone;
        });
        const outcome = r.l.shutdown("test");
        await r.clock.advance(DRAIN_MS);
        ctx.equal(bStartedWhileA, true, "b started while a was pending");
        await r.clock.advance(DEADLINE_MS);
        ctx.equal(await outcome, { ok: true, value: undefined }, "outcome");
      },
    },
    {
      name: "a hook or task registered during the drain delay still runs",
      async run(factory, ctx) {
        const r = rig(factory);
        const outcome = r.l.shutdown("test");
        await r.clock.advance(DRAIN_MS / 2);
        let hookRan = false;
        let taskRuns = 0;
        let runsAtUnready: number | undefined;
        ctx.equal(
          r.l.onShutdown("close-resources", "late-but-in-time", () => {
            hookRan = true;
          }),
          true,
          "hook accepted",
        );
        r.l.every({
          name: "late-task",
          intervalMs: 100,
          immediate: true,
          run: () => Promise.resolve(void (taskRuns += 1)),
        });
        r.l.onShutdown("unready", "observe", () => {
          runsAtUnready = taskRuns;
        });
        await r.clock.advance(DRAIN_MS + DEADLINE_MS);
        ctx.equal(await outcome, { ok: true, value: undefined }, "outcome");
        ctx.equal(hookRan, true, "hook ran");
        check(ctx, (runsAtUnready ?? 0) >= 1, "task ran before unready");
      },
    },
    {
      name: "past the deadline a hook for any phase is refused and logged",
      async run(factory, ctx) {
        const r = rig(factory);
        r.l.onShutdown("flush", "hangs", never);
        const outcome = r.l.shutdown("test");
        await r.clock.advance(DRAIN_MS + DEADLINE_MS);
        ctx.equal((await outcome).ok, false, "deadline exceeded");
        let ran = false;
        const accepted = r.l.onShutdown("close-resources", "too-late", () => {
          ran = true;
        });
        await r.clock.advance(DEADLINE_MS);
        ctx.equal(accepted, false, "refused");
        ctx.equal(ran, false, "never runs");
        check(
          ctx,
          r.lines().some((l) => l.event === "lifecycle.hook_too_late" && l["hook"] === "too-late"),
          "logged",
        );
      },
    },
    {
      name: "readiness turns 503 when shutdown starts, before stop-accepting",
      async run(factory, ctx) {
        const r = rig(factory);
        ctx.equal((await r.l.readiness()).status, 200, "before");
        let atStop: number | undefined;
        r.l.onShutdown("stop-accepting", "probe", async () => {
          atStop = (await r.l.readiness()).status;
        });
        const outcome = r.l.shutdown("test");
        ctx.equal(r.l.draining, true, "draining at once");
        ctx.equal((await r.l.readiness()).status, 503, "during the drain delay");
        await r.clock.advance(DRAIN_MS + DEADLINE_MS);
        await outcome;
        ctx.equal(atStop, 503, "in stop-accepting");
        ctx.equal((await r.l.health()).status, "draining", "health status");
      },
    },
    {
      name: "a failing hook does not stop later phases",
      async run(factory, ctx) {
        const r = rig(factory);
        const ran: string[] = [];
        r.l.onShutdown("unready", "rejects", () => Promise.reject(new Error("boom")));
        r.l.onShutdown("flush", "throws", () => {
          throw new Error("boom");
        });
        r.l.onShutdown("flush", "flush-ok", () => {
          ran.push("flush-ok");
        });
        r.l.onShutdown("close-resources", "last", () => {
          ran.push("last");
        });
        const outcome = await shutDown(r);
        ctx.equal(ran, ["flush-ok", "last"], "later hooks ran");
        ctx.equal(outcome.ok, false, "outcome failed");
        if (!outcome.ok) {
          ctx.equal(outcome.error.kind, "hooks_failed", "kind");
          ctx.equal(
            outcome.error.kind === "hooks_failed" ? outcome.error.failed : [],
            ["rejects", "throws"],
            "failed hooks",
          );
        }
      },
    },
    {
      name: "the deadline ends the process with exit 1",
      async run(factory, ctx) {
        const r = rig(factory);
        let lastRan = false;
        // Settles after the deadline, so only the deadline itself can keep close-resources from starting.
        r.l.onShutdown("flush", "too-slow", () => after(r.clock, DEADLINE_MS * 2));
        r.l.onShutdown("close-resources", "after", () => {
          lastRan = true;
        });
        r.l.installSignalHandlers(r.proc);
        r.proc.emit("SIGTERM");
        await r.clock.advance(DRAIN_MS + DEADLINE_MS);
        ctx.equal(r.proc.exits, [1], "exit code");
        await r.clock.advance(DEADLINE_MS * 2);
        ctx.equal(lastRan, false, "no phase starts after the deadline");
        const outcome = await r.l.shutdown("again");
        const failure = outcome.ok ? undefined : outcome.error;
        ctx.equal(
          failure?.kind === "deadline_exceeded" ? failure.phase : failure?.kind,
          "flush",
          "deadline_exceeded in the phase that hung",
        );
      },
    },
    {
      name: "a clean shutdown on a signal exits 0",
      async run(factory, ctx) {
        const r = rig(factory);
        r.l.installSignalHandlers(r.proc);
        r.proc.emit("SIGINT");
        ctx.equal(r.proc.exits, [], "no exit during the drain delay");
        await r.clock.advance(DRAIN_MS + DEADLINE_MS);
        ctx.equal(r.proc.exits, [0], "exit code");
      },
    },
    {
      name: "a failing hook on a signal exits 1",
      async run(factory, ctx) {
        const r = rig(factory);
        r.l.onShutdown("flush", "throws", () => {
          throw new Error("boom");
        });
        r.l.installSignalHandlers(r.proc);
        r.proc.emit("SIGTERM");
        await r.clock.advance(DRAIN_MS + DEADLINE_MS);
        ctx.equal(r.proc.exits, [1], "exit code");
      },
    },
    {
      name: "a signal is handled once: later signals of either kind are ignored",
      async run(factory, ctx) {
        const r = rig(factory);
        let runs = 0;
        r.l.onShutdown("flush", "count", () => {
          runs += 1;
        });
        r.l.installSignalHandlers(r.proc);
        r.proc.emit("SIGTERM");
        r.proc.emit("SIGTERM");
        r.proc.emit("SIGINT");
        ctx.equal(r.proc.ended, undefined, "a repeat does not end the process");
        await r.clock.advance(DRAIN_MS);
        r.proc.emit("SIGTERM");
        await r.clock.advance(DEADLINE_MS);
        ctx.equal(runs, 1, "hook runs");
        ctx.equal(r.proc.exits, [0], "one exit");
        ctx.equal(r.proc.ended, { kind: "exit", code: 0 }, "ended by the exit");
      },
    },
    {
      name: "every shutdown call returns the one outcome",
      async run(factory, ctx) {
        const r = rig(factory);
        let runs = 0;
        r.l.onShutdown("unready", "count", () => {
          runs += 1;
        });
        const first = r.l.shutdown("one");
        const second = r.l.shutdown("two");
        await r.clock.advance(DRAIN_MS + DEADLINE_MS);
        ctx.equal(await first, await second, "same outcome");
        ctx.equal(runs, 1, "hook runs");
      },
    },
    {
      name: "periodic tasks stop first: aborted and settled before any unready hook",
      async run(factory, ctx) {
        const r = rig(factory);
        let aborted = false;
        let settled = false;
        r.l.every({
          name: "slow",
          intervalMs: 100,
          immediate: true,
          async run(signal) {
            await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
            aborted = signal.aborted;
            await Promise.resolve();
            settled = true;
          },
        });
        let seen: { aborted: boolean; settled: boolean } | undefined;
        r.l.onShutdown("unready", "observe", () => {
          seen = { aborted, settled };
        });
        await shutDown(r);
        ctx.equal(seen, { aborted: true, settled: true }, "task state in unready");
      },
    },
    {
      name: "a run of a task cancelled just before shutdown is settled before any unready hook",
      async run(factory, ctx) {
        const r = rig(factory, { drainDelayMs: 0 });
        let settled = false;
        const cancel = r.l.every({
          name: "cancelled",
          intervalMs: 100,
          immediate: true,
          async run() {
            await after(r.clock, 300);
            settled = true;
          },
        });
        await r.clock.advance(0);
        cancel();
        let seen: boolean | undefined;
        r.l.onShutdown("unready", "observe", () => {
          seen = settled;
        });
        const outcome = r.l.shutdown("test");
        await r.clock.advance(DEADLINE_MS);
        ctx.equal(await outcome, { ok: true, value: undefined }, "outcome");
        ctx.equal(seen, true, "the run had settled in unready");
      },
    },
    {
      name: "periodic tasks keep running through the drain delay and never after shutdown stops them",
      async run(factory, ctx) {
        const r = rig(factory);
        let runs = 0;
        r.l.every({ name: "tick", intervalMs: 100, run: () => Promise.resolve(void (runs += 1)) });
        const outcome = r.l.shutdown("test");
        await r.clock.advance(DRAIN_MS);
        check(ctx, runs >= DRAIN_MS / 100 - 1, "ran during the drain delay");
        await r.clock.advance(DEADLINE_MS);
        await outcome;
        const before = runs;
        let late = 0;
        r.l.every({
          name: "late",
          intervalMs: 100,
          immediate: true,
          run: () => Promise.resolve(void (late += 1)),
        });
        await r.clock.advance(1_000);
        ctx.equal(runs, before, "no run after the stop");
        ctx.equal(late, 0, "a task registered after the stop never runs");
      },
    },
    {
      name: "periodic runs never overlap",
      async run(factory, ctx) {
        const r = rig(factory);
        let active = 0;
        let most = 0;
        let runs = 0;
        r.l.every({
          name: "long",
          intervalMs: 100,
          async run() {
            active += 1;
            runs += 1;
            most = Math.max(most, active);
            await new Promise<void>((resolve) => r.clock.setTimeout(resolve, 250));
            active -= 1;
          },
        });
        await r.clock.advance(2_000);
        ctx.equal(most, 1, "at most one run at a time");
        check(ctx, runs >= 2, "it ran more than once");
      },
    },
    {
      name: "a failing run is logged and the task keeps running",
      async run(factory, ctx) {
        const r = rig(factory);
        let runs = 0;
        r.l.every({
          name: "flaky",
          intervalMs: 100,
          run: () => {
            runs += 1;
            return Promise.reject(new Error("tick failed"));
          },
        });
        await r.clock.advance(350);
        ctx.equal(runs, 3, "runs");
        const failures = r.lines().filter((l) => l.level === "error" && l["task"] === "flaky");
        ctx.equal(failures.length, 3, "one error line per failed run");
      },
    },
    {
      name: "cancelling a task aborts its signal and stops its runs",
      async run(factory, ctx) {
        const r = rig(factory);
        let runs = 0;
        let signal: AbortSignal | undefined;
        const cancel = r.l.every({
          name: "c",
          intervalMs: 100,
          immediate: true,
          run: (s) => {
            signal = s;
            runs += 1;
            return Promise.resolve();
          },
        });
        await r.clock.advance(0);
        cancel();
        await r.clock.advance(500);
        ctx.equal(runs, 1, "runs");
        ctx.equal(signal?.aborted, true, "aborted");
      },
    },
    {
      name: "a not_configured component stays 200 while a configured but failed one gives 503",
      async run(factory, ctx) {
        const r = rig(factory);
        r.l.register(component("optional-feature", () => "not_configured"));
        r.l.register(component("store", () => "ok"));
        ctx.equal((await r.l.readiness()).status, 200, "not_configured is ready");
        ctx.equal((await r.l.health()).status, "ok", "health ok");
        r.l.register(component("broken", () => Promise.resolve("failed")));
        ctx.equal((await r.l.readiness()).status, 503, "failed gating is not ready");
        const h = await r.l.health();
        ctx.equal(h.status, "degraded", "health degraded");
        ctx.equal(h.components["broken"], { status: "failed", gatesReadiness: true }, "entry");
      },
    },
    {
      name: "a failed component that does not gate readiness is reported and stays ready",
      async run(factory, ctx) {
        const r = rig(factory);
        r.l.register(component("refresh", () => "failed", false));
        ctx.equal((await r.l.readiness()).status, 200, "ready");
        const h = await r.l.health();
        ctx.equal(h.status, "degraded", "degraded");
        ctx.equal(h.components["refresh"]?.status, "failed", "reported");
      },
    },
    {
      name: "a component whose status throws, hangs or answers nonsense counts as failed",
      async run(factory, ctx) {
        const r = rig(factory);
        r.l.register(
          component("throws", () => {
            throw new Error("probe");
          }),
        );
        r.l.register(component("hangs", never));
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a wrong answer on purpose
        r.l.register(component("nonsense", () => "maybe" as ComponentStatus));
        const pending = r.l.health();
        await r.clock.advance(STATUS_TIMEOUT_MS);
        const h = await pending;
        ctx.equal(
          Object.fromEntries(Object.entries(h.components).map(([k, v]) => [k, v.status])),
          { throws: "failed", hangs: "failed", nonsense: "failed" },
          "statuses",
        );
      },
    },
    {
      name: "a detail that throws, is async or cannot be written as JSON is left out",
      async run(factory, ctx) {
        const r = rig(factory);
        const bad: Record<string, () => Record<string, unknown>> = {
          throws: () => {
            throw new Error("detail");
          },
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an async detail on purpose
          async: () => Promise.resolve({ n: 1 }) as unknown as Record<string, unknown>,
          bigint: () => ({ rows: 10n }),
          cycle: () => {
            const o: Record<string, unknown> = {};
            o["self"] = o;
            return o;
          },
        };
        for (const [name, detail] of Object.entries(bad))
          r.l.register({ name, gatesReadiness: false, status: () => "ok", detail });
        const h = await r.l.health();
        ctx.equal(
          h.components,
          Object.fromEntries(
            Object.keys(bad).map((k) => [k, { status: "ok", gatesReadiness: false }]),
          ),
          "entries without detail",
        );
        ctx.equal((await r.l.readiness()).status, 200, "still ready");
      },
    },
    {
      name: "the health report carries the build identity, the start time and details",
      async run(factory, ctx) {
        const r = rig(factory);
        r.l.register({
          name: "queue",
          gatesReadiness: false,
          status: () => "ok",
          detail: () => ({ depth: 3 }),
        });
        await r.clock.advance(60_000);
        ctx.equal(
          await r.l.health(),
          {
            status: "ok",
            version: BUILD.version,
            commit: BUILD.commit,
            startedAt: new Date(START).toISOString(),
            components: { queue: { status: "ok", gatesReadiness: false, detail: { depth: 3 } } },
          },
          "report",
        );
      },
    },
    {
      name: "liveness stays 200 while draining",
      async run(factory, ctx) {
        const r = rig(factory);
        ctx.equal(r.l.liveness().status, 200, "before");
        const outcome = r.l.shutdown("test");
        ctx.equal(r.l.liveness().status, 200, "draining");
        await r.clock.advance(DRAIN_MS + DEADLINE_MS);
        await outcome;
      },
    },
  ],
);

/** Runs lifecycleContract against a Lifecycle implementation: `make` returns its factory. */
export const describeLifecycleConformance = (
  make: Make<LifecycleFactory>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(lifecycleContract, make, api, o);

// ---- processContract ----

const scenarioCase = (
  name: string,
  scenario: ProcessScenario,
  expected: Awaited<ReturnType<ProcessHarness>>,
): { name: string; run(h: ProcessHarness, ctx: CaseContext): Promise<void> } => ({
  name,
  async run(harness, ctx) {
    ctx.equal(await harness(scenario), expected, name);
  },
});

export const processContract: Contract<ProcessHarness> = defineContract<ProcessHarness>("process", [
  scenarioCase(
    "a handler runs on its signal",
    { handle: ["SIGTERM"], deliver: ["SIGTERM"] },
    { handled: ["SIGTERM"], ended: { kind: "exit", code: 0 } },
  ),
  scenarioCase(
    "a handler runs once: the next delivery finds none and ends the process",
    { handle: ["SIGTERM"], deliver: ["SIGTERM", "SIGTERM"] },
    { handled: ["SIGTERM"], ended: { kind: "signal", signal: "SIGTERM" } },
  ),
  scenarioCase(
    "each signal reaches its own handler",
    { handle: ["SIGTERM", "SIGINT"], deliver: ["SIGINT", "SIGTERM"] },
    { handled: ["SIGINT", "SIGTERM"], ended: { kind: "exit", code: 0 } },
  ),
  scenarioCase(
    "exit ends the process with its code",
    { handle: ["SIGTERM"], deliver: ["SIGTERM", "SIGINT"], exitOn: { signal: "SIGTERM", code: 3 } },
    { handled: ["SIGTERM"], ended: { kind: "exit", code: 3 } },
  ),
  scenarioCase(
    "a signal without a handler ends the process",
    { handle: ["SIGTERM"], deliver: ["SIGINT"] },
    { handled: [], ended: { kind: "signal", signal: "SIGINT" } },
  ),
]);

/** Runs processContract against a ProcessSurface through a harness that arms and signals it. */
export const describeProcessConformance = (
  make: Make<ProcessHarness>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(processContract, make, api, o);
