import {
  type AgentCommand,
  type AgentEventBody,
  type AgentRequest,
  checkDecision,
  type DecidedBy,
  type Decision,
  type InprocTool,
  type RequestClosedEvent,
  type Settled,
  type StartSpec,
  type ToolCall,
} from "@keel-kit/agent-contract";
import { type Cancel, withTimeout } from "@keel-kit/base";
import { z } from "zod";
import type { DeclaredTool, PermissionPolicy, PolicyContext, PolicyVerdict } from "./policy.ts";
import type { ManagerOptions } from "./types.ts";

interface Pending {
  request: AgentRequest;
  now: Judge;
  /** Aborted as soon as the engine no longer waits for an answer. */
  signal: AbortSignal;
  /** Whether the policy has spoken for the mode that holds now. */
  judged: boolean;
  /** The policy's running answer to a question that was open when the mode changed. */
  review?: Promise<DecidedBy | undefined>;
  /** Why a mode of the host forbids the call, which no person overrules. */
  denial?: string;
  /** How many allows of the person wait for the policy. */
  held: number;
  by?: DecidedBy;
  expired?: boolean;
  cancel?: Cancel;
}
export function refused(
  reason: Extract<Settled, { status: "refused" }>["reason"],
  message?: string,
): Settled {
  return { status: "refused", reason, ...(message === undefined ? {} : { message }) };
}

/**
 * The app's own tool behind a call, from the in-process servers it started the session with. An engine names
 * such a tool plainly beside its server, or as mcp__server__tool.
 */
function ownTool(mcp: StartSpec["mcp"], call: ToolCall): InprocTool | undefined {
  if (mcp === "inherit") return undefined;
  for (const [server, s] of Object.entries(mcp.strict)) {
    if (s.transport !== "inproc") continue;
    const found = s.tools.find(
      ({ name }) =>
        call.name === `mcp__${server}__${name}` || (call.server === server && call.name === name),
    );
    if (found) return found;
  }
  return undefined;
}
/** What the app said about the tool of a call. */
export function declaredTool(
  mcp: StartSpec["mcp"],
  call: ToolCall | undefined,
): DeclaredTool | undefined {
  const found = call && ownTool(mcp, call);
  if (!found) return undefined;
  return {
    ...(found.family === undefined ? {} : { family: found.family }),
    ...(found.askFirst === undefined ? {} : { askFirst: found.askFirst }),
  };
}
/** The call with the title the app gave its tool. Nobody else may set one, because a person decides by it. */
export function titled(mcp: StartSpec["mcp"], { title: _, ...call }: ToolCall): ToolCall {
  const title = ownTool(mcp, call)?.title;
  return title === undefined ? call : { ...call, title };
}

const PolicyVerdictSchema: z.ZodType<PolicyVerdict> = z.discriminatedUnion("verdict", [
  z.object({ verdict: z.literal("allow"), scope: z.enum(["once", "session"]).default("once") }),
  z.object({
    verdict: z.literal("deny"),
    message: z.string(),
    forPerson: z.string().exactOptional(),
  }),
  z.object({ verdict: z.literal("ask") }),
]);
const unchecked: PolicyVerdict = {
  verdict: "deny",
  message: "Not run: the app could not check whether this is allowed.",
};

/** An estimate: long enough for a check over the network, short enough that a person still waits for it. */
const POLICY_TIMEOUT_MS = 30_000;

/** The policy's answer in the terms the request offers, or undefined when a person decides. */
function automatic({ risk, offered }: AgentRequest, verdict: PolicyVerdict): Decision | undefined {
  if (verdict.verdict === "deny")
    return offered.includes("deny")
      ? {
          kind: "deny",
          message: verdict.message,
          ...(verdict.forPerson !== undefined && { forPerson: verdict.forPerson }),
        }
      : { kind: "cancel" };
  if (verdict.verdict === "ask" || risk === "decision") return undefined;
  return {
    kind: "allow",
    scope: offered.includes("allow_session") ? (verdict.scope ?? "once") : "once",
  };
}

/** Waits for `work`, but no longer than the engine waits for the answer. */
function unlessGone(signal: AbortSignal, work: Promise<unknown>): Promise<unknown> {
  const { promise: gone, resolve } = Promise.withResolvers<void>();
  const stop = () => resolve();
  if (signal.aborted) stop();
  signal.addEventListener("abort", stop, { once: true });
  return Promise.race([work, gone]).finally(() => signal.removeEventListener("abort", stop));
}

/** The policy with what it may know, read again for every question to it. */
export type Judge = () => readonly [PermissionPolicy, PolicyContext];

export function requestBook(
  key: string,
  o: ManagerOptions,
  dispatch: (c: AgentCommand) => Promise<Settled>,
  interrupt: () => void,
  failure: (cause: unknown) => void,
  /** An answer did not reach the engine, so its request waits again. */
  reopened: () => void,
  stopped: AbortSignal,
) {
  const pending = new Map<string, Pending>();
  /** One per request the engine still waits for, aborted as soon as it no longer does. */
  const wanted = new Map<string, AbortController>();
  /** The person's changes of mode that are still on their way, each until it holds or has failed. */
  const changes = new Set<Promise<void>>();
  const owned = (id: string) => o.ownsRequest?.(key, id) ?? false;

  /** The policy's verdict. One that throws, is too slow or says nothing valid denies. */
  async function consult(
    { request, signal }: Pending,
    [policy, ctx]: ReturnType<Judge>,
  ): Promise<PolicyVerdict> {
    try {
      const answer = await withTimeout(
        Promise.resolve(policy(request, ctx)),
        o.policyTimeoutMs ?? POLICY_TIMEOUT_MS,
        { clock: o.clock, signal },
      );
      if (!answer.ok) throw new Error(answer.error.message);
      return PolicyVerdictSchema.parse(answer.value);
    } catch (cause) {
      if (!signal.aborted) o.logger?.error("session.policy_failed", { key, err: cause });
      return unchecked;
    }
  }

  /**
   * Who decides: the policy, once its answer has reached the engine, or a person. Undefined when the engine
   * took the request back meanwhile.
   */
  async function decide(p: Pending): Promise<DecidedBy | undefined> {
    const { request, signal } = p;
    const id = request.requestKey;
    let asked: ReturnType<Judge>;
    let verdict: PolicyVerdict;
    do {
      asked = p.now();
      verdict = await consult(p, asked);
      // An answer given while the mode changed is about the old one.
    } while (!signal.aborted && p.now()[1].settings.mode !== asked[1].settings.mode);
    // From here to the answer nothing waits, so no change of mode comes between.
    delete p.review;
    if (signal.aborted) return undefined;
    pending.set(id, p);
    // Another answer is on its way. If it fails, the policy is asked again.
    if (p.by) return "person";
    p.judged = true;
    delete p.denial;
    if (o.modes && verdict.verdict === "deny") p.denial = verdict.message;
    const decision = automatic(request, verdict);
    if (!decision || owned(id) || (decision.kind === "allow" && p.held)) return "person";
    const result = await respond(p, decision, "policy");
    return result.status === "ok" ? "policy" : "person";
  }
  function review(p: Pending) {
    p.review ??= decide(p);
    return p.review;
  }

  async function respond(p: Pending, d: Decision, by: DecidedBy): Promise<Settled> {
    if (p.by) return refused("unknown_request");
    const valid = checkDecision(p.request, d);
    if (!valid.ok) return refused("rejected", valid.error.message);
    const { requestKey } = p.request;
    if (by === "person" && valid.value.kind === "allow" && !owned(requestKey)) {
      const late = !p.judged || changes.size > 0;
      p.held++;
      try {
        if (changes.size) await unlessGone(p.signal, Promise.all(changes));
        while (!p.judged && !p.by && !p.signal.aborted) await review(p);
      } finally {
        p.held--;
      }
      if (p.denial !== undefined) return refused("rejected", p.denial);
      if (p.by || (late && p.signal.aborted)) return refused("unknown_request");
    }
    p.by = by;
    const result = await dispatch({ op: "respond", requestKey, decision: valid.value });
    if (result.status !== "ok") {
      delete p.by;
      if (!p.judged && !p.signal.aborted) void review(p).catch(failure);
      reopened();
    }
    return result;
  }

  async function expire(p: Pending) {
    const { requestKey, offered } = p.request;
    if (pending.get(requestKey) !== p || p.by) return;
    p.expired = true;
    const d: Decision = offered.includes("deny")
      ? { kind: "deny", message: "Request expired" }
      : { kind: "cancel" };
    const result = await respond(p, d, "policy");
    if (result.status !== "ok" && pending.get(requestKey) === p) interrupt();
  }

  return {
    /** Whether a request still has no answer. */
    get waiting(): boolean {
      return Array.from(pending.values()).some((p) => !p.by);
    },
    /** Sees every event when the engine emits it, before the ones ahead of it have been worked off. */
    emitted(b: AgentEventBody): void {
      if (b.type === "request_open") {
        const id = b.request.requestKey;
        if (!wanted.has(id)) wanted.set(id, new AbortController());
      } else if (b.type === "request_closed") wanted.get(b.requestKey)?.abort();
      else if (
        b.type === "session_exited" ||
        (b.type === "turn_ended" && b.outcome === "interrupted")
      )
        for (const request of wanted.values()) request.abort();
    },
    /** Who decides. Undefined when the engine took the request back, so that nobody is asked. */
    async open(request: AgentRequest, now: Judge): Promise<DecidedBy | undefined> {
      const id = request.requestKey;
      const signal = AbortSignal.any([stopped, wanted.get(id)?.signal ?? stopped]);
      const p: Pending = { request, now, signal, judged: true, held: 0 };
      const by =
        request.kind === "permission" && !signal.aborted ? await decide(p) : ("person" as const);
      if (by === "policy") return by;
      if (signal.aborted) {
        pending.delete(id);
        wanted.delete(id);
        return undefined;
      }
      pending.set(id, p);
      const ms = o.requestTimeoutMs[request.kind];
      if (ms != null)
        p.cancel = o.clock.setTimeout(() => {
          void expire(p);
        }, ms);
      return "person";
    },
    /**
     * Notes a change of mode the moment the person asks for it. An allow given after that waits until the
     * change holds or has failed, so that what was pressed first counts first.
     */
    modeChanging(change: Promise<Settled>): Promise<Settled> {
      const done = change.then(
        () => {},
        () => {},
      );
      changes.add(done);
      void done.then(() => changes.delete(done));
      return change;
    },
    /**
     * The host's mode has changed, so the policy judges every permission without an answer again. An allow of
     * the person waits for that from now on.
     */
    modeChanged(): void {
      for (const [id, p] of pending) {
        if (p.request.kind !== "permission") continue;
        p.judged = false;
        if (!p.by && !owned(id)) void review(p).catch(failure);
      }
    },
    reply(id: string, d: Decision, owner: boolean): Promise<Settled> {
      const p = pending.get(id);
      if (!p || (owner && !owned(id))) return Promise.resolve(refused("unknown_request"));
      if (!owner && owned(id)) return Promise.resolve(refused("rejected"));
      return respond(p, d, "person");
    },
    /** Undefined for a request that was never opened. */
    close(b: RequestClosedEvent): RequestClosedEvent | undefined {
      wanted.delete(b.requestKey);
      const p = pending.get(b.requestKey);
      if (!p) return undefined;
      p.cancel?.();
      pending.delete(b.requestKey);
      return { ...b, by: p.by ?? b.by ?? "backend", how: p.expired ? "expired" : b.how };
    },
    clear(): RequestClosedEvent[] {
      return Array.from(pending.keys()).flatMap(
        (requestKey) =>
          this.close({ type: "request_closed", requestKey, how: "expired", by: "backend" }) ?? [],
      );
    },
  };
}
