// The Driver contract. Its cases derive from the subject's capabilities: every verb outside them must
// answer UNSUPPORTED, and the verbs inside them must keep the shared rules.
import { type CaseContext, type Contract, defineContract } from "@keel-kit/contract-kit";
import { err, type Result } from "@keel-kit/result";
import type { Driver } from "../driver.ts";
import { envelopeSchema, exitOfEnvelope, toEnvelope } from "../envelope.ts";
import {
  type DriveFailure,
  DriveFailures,
  exitOf,
  exitOfFailure,
  needsOwnerFailure,
} from "../failures.ts";
import { locatorOptionsFor, parseLocator, writeCondition } from "../grammar.ts";
import {
  type Condition,
  EXIT,
  type Locator,
  NEEDS_OWNER_REASONS,
  POINT_UNITS,
  type Point,
  TARGET_KINDS,
  UNITS_BY_TARGET,
  VERBS,
  type Verb,
} from "../model.ts";
import { isInsideDir } from "../scratch.ts";

/** One driver under test, freshly started for each case. */
export interface DriverSubject {
  readonly driver: Driver;
  /** The session's scratch directory; artifacts must land inside it. */
  readonly scratch: string;
  /** A condition that never holds on this subject, for the timeout case. */
  readonly unmet: Condition;
  /** A condition that holds on the start screen; when given, wait must succeed on it. */
  readonly met?: Condition;
  /** Lets ms pass on the driver's clock. A driver on the real clock leaves it out. */
  readonly pass?: (ms: number) => Promise<void>;
  /**
   * Makes the driver record at least one log entry and one request, for whichever of logs and requests are
   * in its capabilities (for example by opening a page that logs and fetches). Leave it out when the start
   * screen already produces them. The marks case fails when there is nothing to filter, because a filter
   * over no entries proves nothing; skip it with a reason for a subject that cannot produce any.
   */
  readonly produce?: () => Promise<void>;
}

const ABSENT_ID = "keel-contract-absent";
const WAIT_MS = 30;
/** The exit code the design gives owner states, written out so the check does not restate the mapping. */
const OWNER_EXIT = 10;

function pointIn(s: DriverSubject, x: number): Point {
  return { unit: UNITS_BY_TARGET[s.driver.kind][0] ?? "css", x, y: x };
}

/** One harmless call per verb; an implementation inside its capabilities may fail it, never fake it. */
const PROBES = {
  open: (s) =>
    s.driver.open(
      s.driver.kind === "web" || s.driver.kind === "ios-sim"
        ? { url: "about:blank" }
        : { app: "keel.contract.absent" },
    ),
  tap: (s) => s.driver.tap({ by: "id", id: ABSENT_ID }),
  drag: (s) => s.driver.drag(pointIn(s, 1), pointIn(s, 2)),
  pinch: (s) => s.driver.pinch(pointIn(s, 1), 1),
  type: (s) => s.driver.type("x", { into: { by: "id", id: ABSENT_ID } }),
  key: (s) => s.driver.key("Shift"),
  scroll: (s) => s.driver.scroll({ dy: 0 }),
  wait: (s) => s.driver.wait(s.unmet, { timeoutMs: 0 }),
  shot: (s) => s.driver.shot("contract-probe"),
  tree: (s) => s.driver.tree(),
  measure: (s) => s.driver.measure([]),
  logs: (s) => s.driver.logs(),
  requests: (s) => s.driver.requests(),
  eval: (s) => s.driver.eval("1"),
  trace: (s) => s.driver.trace("start"),
} satisfies Record<Verb, (s: DriverSubject) => Promise<Result<unknown, DriveFailure>>>;

/**
 * Every failure: a known kind with a hint, valid on the wire, NEEDS_OWNER with a reason, and exit 10 exactly
 * when it is an owner state.
 */
function checkFailure(ctx: CaseContext, f: DriveFailure, label: string): void {
  ctx.equal(DriveFailures.is(f), true, `${label}: a DriveFailure`);
  ctx.equal(
    DriveFailures.schema.safeParse(DriveFailures.toWire(f)).success,
    true,
    `${label}: wire form`,
  );
  ctx.equal(f.hint.trim().length > 0, true, `${label}: hint`);
  if (f.kind === "NEEDS_OWNER")
    ctx.equal(f.needsOwner !== undefined, true, `${label}: owner reason`);
  const owner = f.kind === "NEEDS_OWNER" || f.needsOwner !== undefined;
  ctx.equal(exitOfFailure(f) === OWNER_EXIT, owner, `${label}: exit 10 exactly for owner states`);
}

/** Each verb that takes a point, called with `at`; only the verbs whose arguments can carry a point. */
const POINT_PROBES: Partial<
  Record<Verb, (s: DriverSubject, at: Point) => Promise<Result<unknown, DriveFailure>>>
> = {
  tap: (s, at) => s.driver.tap({ by: "point", at }),
  drag: (s, at) => s.driver.drag(at, at),
  pinch: (s, at) => s.driver.pinch(at, 1),
  type: (s, at) => s.driver.type("x", { into: { by: "point", at } }),
  scroll: (s, at) => s.driver.scroll({ into: { by: "point", at } }),
  wait: (s, at) => s.driver.wait({ kind: "visible", at: { by: "point", at } }, { timeoutMs: 0 }),
  measure: (s, at) => s.driver.measure([{ by: "point", at } satisfies Locator]),
};

function closeAfter(s: DriverSubject, ctx: CaseContext): void {
  ctx.onCleanup(async () => {
    await s.driver.close();
  });
}

/** Lets the wait's time pass on a fake clock while the wait runs. */
async function settle<T>(s: DriverSubject, p: Promise<T>, ms: number): Promise<T> {
  if (s.pass !== undefined) await s.pass(ms);
  return p;
}

export const driverContract: Contract<DriverSubject> = defineContract<DriverSubject>("driver", [
  {
    name: "kind and capabilities come from the closed sets",
    run(s, ctx) {
      closeAfter(s, ctx);
      ctx.equal(TARGET_KINDS.includes(s.driver.kind), true, "kind");
      ctx.equal(
        [...s.driver.capabilities].filter((v) => !VERBS.includes(v)),
        [],
        "unknown verbs in capabilities",
      );
    },
  },
  {
    name: "every verb outside capabilities returns UNSUPPORTED with a hint, exit 7",
    async run(s, ctx) {
      closeAfter(s, ctx);
      for (const verb of VERBS.filter((v) => !s.driver.capabilities.has(v))) {
        const r = await PROBES[verb](s);
        ctx.equal(r.ok ? "ok" : r.error.kind, "UNSUPPORTED", `${verb}: kind`);
        if (r.ok) continue;
        checkFailure(ctx, r.error, verb);
        ctx.equal(r.error.message.includes(verb), true, `${verb}: message names the verb`);
        ctx.equal(exitOf(r.error.kind), EXIT.unsupported, `${verb}: exit`);
      }
    },
  },
  {
    name: "a verb inside capabilities never answers UNSUPPORTED",
    async run(s, ctx) {
      closeAfter(s, ctx);
      for (const verb of VERBS.filter((v) => s.driver.capabilities.has(v))) {
        const r = await settle(s, PROBES[verb](s), 0);
        if (r.ok) continue;
        ctx.equal(r.error.kind === "UNSUPPORTED", false, `${verb}: answered UNSUPPORTED`);
        checkFailure(ctx, r.error, verb);
      }
    },
  },
  {
    name: "shot writes only inside scratch",
    async run(s, ctx) {
      closeAfter(s, ctx);
      if (!s.driver.capabilities.has("shot")) {
        const r = await s.driver.shot("contract-shot");
        ctx.equal(r.ok ? "ok" : r.error.kind, "UNSUPPORTED", "shot outside capabilities");
        return;
      }
      const paths: string[] = [];
      for (const name of ["contract-shot", undefined]) {
        const r = await s.driver.shot(name);
        ctx.equal(r.ok, true, `shot(${name ?? ""}) succeeds`);
        if (!r.ok) continue;
        ctx.equal(r.value.kind, "screenshot", "artifact kind");
        ctx.equal(isInsideDir(r.value.path, s.scratch), true, `${r.value.path} inside scratch`);
        paths.push(r.value.path);
      }
      ctx.equal(new Set(paths).size, paths.length, "an unnamed shot takes a path of its own");
      // No shot overwrites another: the named shot's name again, and the unnamed shot's file name.
      const unnamed = paths[1]?.split("/").at(-1);
      for (const name of ["contract-shot", ...(unnamed === undefined ? [] : [unnamed])]) {
        const r = await s.driver.shot(name);
        ctx.equal(r.ok ? "ok" : r.error.kind, "USAGE", `shot(${name}) again refused as USAGE`);
        if (!r.ok) checkFailure(ctx, r.error, `shot(${name}) again`);
      }
      for (const name of ["../escape", "a/b", "/abs"]) {
        const r = await s.driver.shot(name);
        if (r.ok) {
          ctx.equal(
            isInsideDir(r.value.path, s.scratch),
            true,
            `shot(${name}) stays inside scratch`,
          );
        } else {
          ctx.equal(r.error.kind, "USAGE", `shot(${name}) refused as USAGE`);
          checkFailure(ctx, r.error, `shot(${name})`);
        }
      }
    },
  },
  {
    name: "wait fails with WAIT_TIMEOUT naming the condition, the timeout, the elapsed time and the last value",
    async run(s, ctx) {
      closeAfter(s, ctx);
      if (!s.driver.capabilities.has("wait")) {
        const r = await s.driver.wait(s.unmet, { timeoutMs: WAIT_MS });
        ctx.equal(r.ok ? "ok" : r.error.kind, "UNSUPPORTED", "wait outside capabilities");
        return;
      }
      const r = await settle(s, s.driver.wait(s.unmet, { timeoutMs: WAIT_MS }), WAIT_MS + 10);
      ctx.equal(r.ok ? "ok" : r.error.kind, "WAIT_TIMEOUT", "kind");
      if (r.ok) return;
      checkFailure(ctx, r.error, "wait");
      ctx.equal(exitOf(r.error.kind), EXIT.timeout, "exit");
      const w = r.error.details?.wait;
      const written = writeCondition(s.unmet);
      ctx.equal(w?.condition, written, "details name the condition");
      ctx.equal(w?.timeoutMs, WAIT_MS, "details name the timeout");
      ctx.equal((w?.elapsedMs ?? -1) >= WAIT_MS, true, "elapsed at least the timeout");
      ctx.equal(w?.last !== undefined, true, "details carry the last value");
      for (const part of [written, `${WAIT_MS} ms`, "last value"]) {
        ctx.equal(r.error.message.includes(part), true, `message names ${part}`);
      }
      if (s.met !== undefined) {
        const m = await settle(s, s.driver.wait(s.met, { timeoutMs: 1_000 }), 0);
        ctx.equal(m.ok, true, `wait for ${writeCondition(s.met)} succeeds`);
      }
    },
  },
  {
    name: "wait refuses a negative or non-finite timeout as USAGE",
    async run(s, ctx) {
      closeAfter(s, ctx);
      if (!s.driver.capabilities.has("wait")) return;
      for (const timeoutMs of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
        const r = await settle(s, s.driver.wait(s.unmet, { timeoutMs }), 0);
        ctx.equal(r.ok ? "ok" : r.error.kind, "USAGE", `timeout ${timeoutMs}: refused`);
        if (!r.ok) checkFailure(ctx, r.error, `timeout ${timeoutMs}`);
      }
    },
  },
  {
    name: "a bare X,Y is refused where both units exist, and a point in a unit the target lacks is USAGE for every verb",
    async run(s, ctx) {
      closeAfter(s, ctx);
      const units = UNITS_BY_TARGET[s.driver.kind];
      const bare = parseLocator("10,20", locatorOptionsFor(s.driver.kind));
      if (units.length > 1) {
        ctx.equal(bare.ok ? "ok" : bare.error.kind, "USAGE", "bare point refused");
      } else {
        ctx.equal(
          bare.ok ? bare.value : undefined,
          { by: "point", at: { unit: units[0], x: 10, y: 20 } },
          "bare point takes the one unit",
        );
      }
      for (const unit of POINT_UNITS.filter((u) => !units.includes(u))) {
        for (const verb of VERBS.filter((v) => s.driver.capabilities.has(v))) {
          const call = POINT_PROBES[verb];
          if (call === undefined) continue;
          const r = await settle(s, call(s, { unit, x: 1, y: 1 }), 0);
          ctx.equal(r.ok ? "ok" : r.error.kind, "USAGE", `${verb} at ${unit}: refused`);
          if (!r.ok) checkFailure(ctx, r.error, `${verb} at ${unit}`);
        }
      }
    },
  },
  {
    name: "logs and requests hand out rising marks and filter by sinceMark",
    async run(s, ctx) {
      closeAfter(s, ctx);
      const state = await s.driver.state();
      ctx.equal(state.kind, s.driver.kind, "state kind");
      ctx.equal(state.closed, false, "open before close");
      if (s.produce !== undefined) await s.produce();
      for (const verb of ["logs", "requests"] as const) {
        if (!s.driver.capabilities.has(verb)) continue;
        const all = await s.driver[verb]();
        ctx.equal(all.ok, true, `${verb} succeeds`);
        if (!all.ok) continue;
        ctx.equal(all.value.length > 0, true, `${verb}: entries to filter (give produce)`);
        const marks = all.value.map((e) => e.mark);
        ctx.equal(
          marks.every(
            (m, i) => Number.isInteger(m) && m >= 1 && (i === 0 || m > (marks[i - 1] ?? 0)),
          ),
          true,
          `${verb}: marks rise from 1`,
        );
        const fromZero = await s.driver[verb]({ sinceMark: 0 });
        ctx.equal(
          fromZero.ok ? fromZero.value.map((e) => e.mark) : [],
          marks,
          `${verb}: sinceMark 0 returns every entry`,
        );
        const first = marks[0] ?? 0;
        const afterFirst = await s.driver[verb]({ sinceMark: first });
        ctx.equal(
          afterFirst.ok ? afterFirst.value.map((e) => e.mark) : [],
          marks.filter((m) => m > first),
          `${verb}: sinceMark returns only later entries`,
        );
        const last = marks.at(-1) ?? 0;
        const after = await s.driver[verb]({ sinceMark: last });
        ctx.equal(after.ok ? after.value.length : -1, 0, `${verb}: nothing after the last mark`);
      }
    },
  },
  {
    name: "answers wrap in envelopes that validate against envelopeSchema",
    async run(s, ctx) {
      closeAfter(s, ctx);
      const answers: [string, Result<unknown, DriveFailure>][] = [
        ["state", { ok: true, value: await s.driver.state() }],
      ];
      for (const verb of VERBS) {
        if (verb === "open" || verb === "drag" || verb === "pinch" || verb === "key") continue;
        answers.push([verb, await settle(s, PROBES[verb](s), 0)]);
      }
      for (const [verb, r] of answers) {
        const e = toEnvelope(verb, r, { session: "contract" });
        const parsed = envelopeSchema.safeParse(JSON.parse(JSON.stringify(e)));
        ctx.equal(parsed.success, true, `${verb}: envelope validates`);
        ctx.equal(e.ok, r.ok, `${verb}: ok mirrors the result`);
        ctx.equal(exitOfEnvelope(e), r.ok ? EXIT.ok : exitOfFailure(r.error), `${verb}: exit code`);
      }
    },
  },
  {
    name: "owner kinds map to exit 10, in the failure and in its envelope",
    run(s, ctx) {
      closeAfter(s, ctx);
      ctx.equal(exitOf("NEEDS_OWNER"), OWNER_EXIT, "NEEDS_OWNER exits 10");
      ctx.equal(EXIT.owner, OWNER_EXIT, "EXIT.owner is 10");
      for (const reason of NEEDS_OWNER_REASONS) {
        const f = needsOwnerFailure(reason, `contract: ${reason}`, "resolve it on the device");
        ctx.equal(exitOfFailure(f), OWNER_EXIT, `${reason}: failure exits 10`);
        const e = toEnvelope("tap", err(f));
        ctx.equal(exitOfEnvelope(e), OWNER_EXIT, `${reason}: envelope exits 10`);
        const wire = envelopeSchema.safeParse(JSON.parse(JSON.stringify(e)));
        ctx.equal(
          wire.success ? exitOfEnvelope(wire.data) : -1,
          OWNER_EXIT,
          `${reason}: envelope read back from JSON exits 10`,
        );
        const other = DriveFailures.make("DEVICE_UNREACHABLE", "contract", {
          hint: "h",
          needsOwner: reason,
        });
        ctx.equal(exitOfFailure(other), OWNER_EXIT, `${reason}: on another kind exits 10`);
      }
    },
  },
  {
    name: "close is idempotent and ends the session",
    async run(s, ctx) {
      const first = await s.driver.close();
      const second = await s.driver.close();
      ctx.equal(typeof first.complete, "boolean", "first report");
      ctx.equal(second.complete, true, "second close is complete");
      ctx.equal(
        second.items.filter((i) => i.outcome === "stopped").length,
        0,
        "second close stops nothing",
      );
      ctx.equal((await s.driver.state()).closed, true, "state after close");
      // Every verb, not just the first: a session that still answers one verb after close is not closed.
      // A verb in capabilities fails as USAGE, the same for every one; a verb outside them stays
      // UNSUPPORTED, because capabilities are checked first whatever the session's state.
      for (const verb of VERBS) {
        const r = await settle(s, PROBES[verb](s), 0);
        const expected = s.driver.capabilities.has(verb) ? "USAGE" : "UNSUPPORTED";
        ctx.equal(r.ok ? "ok" : r.error.kind, expected, `${verb} after close fails as ${expected}`);
        if (!r.ok) checkFailure(ctx, r.error, `${verb} after close`);
      }
    },
  },
]);
