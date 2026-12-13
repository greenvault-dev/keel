// Drives one backend session for the contract: collects what it emits, dispatches commands through the
// never-throws and settle-bound checks, and waits by moving the fake clock, never real time.
import type { IdSource } from "@keel-kit/base";
import { sequentialIds } from "@keel-kit/base/testing/ids";
import type { AgentSession, Capabilities, Outcome, Settled, StartSpec } from "../backend.ts";
import type { AgentEventBody } from "../events.ts";
import { SettledSchema } from "../wire.ts";
import { checkEventInvariants } from "./invariants.ts";
import type { BackendSubject } from "./roles.ts";
import { ConformanceError, check, show } from "./support.ts";

/** One started session and everything it emitted. */
export interface Driven {
  readonly session: AgentSession;
  readonly events: AgentEventBody[];
  readonly caps: Capabilities;
  /** Moves the fake clock until `ready()` holds; fails after `bound` ms of fake time (default settleBoundMs). */
  waitFor(ready: () => boolean, what: string, bound?: number): Promise<void>;
  /** Dispatches any value: fails when dispatch throws or returns no Outcome; settles a pending one in bound. */
  dispatch(c: unknown, what?: string): Promise<Settled>;
  /** stop(), checked: resolves within bound, after session_exited, which it emitted exactly once. */
  stop(): Promise<void>;
  /** Fails when the stream so far breaks an invariant. */
  checkInvariants(): void;
  index(pred: (b: AgentEventBody) => boolean, from?: number): number;
  find<T extends AgentEventBody["type"]>(
    type: T,
    pred?: (b: Extract<AgentEventBody, { type: T }>) => boolean,
  ): Extract<AgentEventBody, { type: T }> | undefined;
  all<T extends AgentEventBody["type"]>(type: T): Extract<AgentEventBody, { type: T }>[];
  readonly exited: () => boolean;
}

const isType =
  <T extends AgentEventBody["type"]>(type: T) =>
  (b: AgentEventBody): b is Extract<AgentEventBody, { type: T }> =>
    b.type === type;

function isOutcome(v: unknown): v is Outcome {
  if (typeof v !== "object" || v === null) return false;
  if (Reflect.get(v, "status") === "pending") {
    const p: unknown = Reflect.get(v, "settled");
    return typeof p === "object" && p !== null && typeof Reflect.get(p, "then") === "function";
  }
  return SettledSchema.safeParse(v).success;
}

/** One id source per subject, shared by every session the case starts, so ids never repeat within a case. */
const subjectIds = new WeakMap<BackendSubject, IdSource>();
function idsOf(subject: BackendSubject): IdSource {
  if (subject.ids !== undefined) return subject.ids;
  let ids = subjectIds.get(subject);
  if (ids === undefined) {
    ids = sequentialIds("conformance-");
    subjectIds.set(subject, ids);
  }
  return ids;
}

/** Starts `spec` on the subject's backend; start itself must not throw. */
export function drive(subject: BackendSubject, spec: StartSpec = subject.spec): Driven {
  const { backend, clock } = subject;
  const events: AgentEventBody[] = [];
  let caps: Capabilities;
  try {
    caps = backend.capabilities();
  } catch (e) {
    throw new ConformanceError(`capabilities() threw: ${String(e)}`);
  }
  const bound = caps.settleBoundMs;
  let session: AgentSession;
  try {
    session = backend.start(spec, {
      emit: (b) => {
        events.push(b);
      },
      clock,
      ids: idsOf(subject),
    });
  } catch (e) {
    throw new ConformanceError(`start() threw: ${String(e)}`);
  }
  const exited = (): boolean => events.some((b) => b.type === "session_exited");
  const waitFor = async (ready: () => boolean, what: string, limit = bound): Promise<void> => {
    const step = Math.max(1, Math.floor(limit / 100));
    for (let spent = 0; !ready(); spent += step) {
      if (spent >= limit)
        throw new ConformanceError(
          `waited ${limit} ms of fake time for ${what}; the session emitted ${show(events.map((b) => b.type))}`,
        );
      await clock.advance(step);
    }
  };
  const settle = async (o: Outcome, what: string): Promise<Settled> => {
    if (o.status !== "pending") return o;
    let out: { value: Settled } | { error: unknown } | undefined;
    o.settled.then(
      (value) => {
        out = { value };
      },
      (error: unknown) => {
        out = { error };
      },
    );
    await waitFor(() => out !== undefined, `the pending outcome of ${what} to settle`);
    if (out === undefined || "error" in out)
      throw new ConformanceError(`the pending outcome of ${what} rejected`);
    check(
      SettledSchema.safeParse(out.value).success,
      `${what} settled with a malformed value ${show(out.value)}`,
    );
    return out.value;
  };
  let stopping: Promise<void> | undefined;
  const driven: Driven = {
    session,
    events,
    caps,
    waitFor,
    exited,
    index: (pred, from = 0) => {
      for (let i = from; i < events.length; i += 1) {
        const b = events[i];
        if (b !== undefined && pred(b)) return i;
      }
      return -1;
    },
    find: (type, pred) => events.filter(isType(type)).find((b) => pred === undefined || pred(b)),
    all: (type) => events.filter(isType(type)),
    async dispatch(c, what = show(c)) {
      let o: unknown;
      try {
        const fn: unknown = Reflect.get(session, "dispatch");
        check(typeof fn === "function", "the session has no dispatch");
        o = Reflect.apply(fn, session, [c]);
      } catch (e) {
        throw new ConformanceError(`dispatch of ${what} threw: ${String(e)}`);
      }
      check(isOutcome(o), `dispatch of ${what} returned no Outcome: ${show(o)}`);
      return await settle(o, what);
    },
    async stop() {
      const before = events.filter((b) => b.type === "session_exited").length;
      let resolved: { exitedThen: boolean } | { error: unknown } | undefined;
      stopping ??= (async () => {
        try {
          await session.stop();
        } catch (e) {
          throw new ConformanceError(`stop() rejected: ${String(e)}`);
        }
      })();
      stopping.then(
        () => {
          resolved = { exitedThen: exited() };
        },
        (error: unknown) => {
          resolved = { error };
        },
      );
      await waitFor(() => resolved !== undefined, "stop() to resolve");
      if (resolved === undefined || "error" in resolved)
        throw new ConformanceError("stop() rejected");
      check(resolved.exitedThen, "stop() resolved before session_exited was emitted");
      const after = events.filter((b) => b.type === "session_exited").length;
      check(
        after === 1,
        `the session emitted session_exited ${after} times (${before} before stop)`,
      );
    },
    checkInvariants() {
      const problems = checkEventInvariants(events);
      check(problems.length === 0, `the event stream breaks invariants: ${problems.join("; ")}`);
    },
  };
  return driven;
}

/** A text part. */
export const text = (t: string): { type: "text"; text: string } => ({ type: "text", text: t });

/** The prompt item of a send. */
export const promptOf = (
  d: Driven,
  clientId: string,
): Extract<AgentEventBody, { type: "item_open" }> | undefined =>
  d.find("item_open", (b) => b.kind === "prompt" && b.clientId === clientId);
