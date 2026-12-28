import {
  type AgentCommand,
  type AgentEventBody,
  type AgentRequest,
  checkDecision,
  type DecidedBy,
  type Decision,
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
  by?: DecidedBy;
  expired?: boolean;
  cancel?: Cancel;
}
export function refused(reason: Extract<Settled, { status: "refused" }>["reason"]): Settled {
  return { status: "refused", reason };
}

/**
 * What the app said about the tool of a call, from the in-process servers it started the session with. An
 * engine names such a tool plainly beside its server, or as mcp__server__tool.
 */
export function declaredTool(
  mcp: StartSpec["mcp"],
  call: ToolCall | undefined,
): DeclaredTool | undefined {
  if (mcp === "inherit" || !call) return undefined;
  for (const [server, s] of Object.entries(mcp.strict)) {
    if (s.transport !== "inproc") continue;
    const found = s.tools.find(
      ({ name }) =>
        call.name === `mcp__${server}__${name}` || (call.server === server && call.name === name),
    );
    if (found)
      return {
        ...(found.family === undefined ? {} : { family: found.family }),
        ...(found.askFirst === undefined ? {} : { askFirst: found.askFirst }),
      };
  }
  return undefined;
}

const PolicyVerdictSchema: z.ZodType<PolicyVerdict> = z.discriminatedUnion("verdict", [
  z.object({ verdict: z.literal("allow"), scope: z.enum(["once", "session"]).default("once") }),
  z.object({ verdict: z.literal("deny"), message: z.string() }),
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
      ? { kind: "deny", message: verdict.message }
      : { kind: "cancel" };
  if (verdict.verdict === "ask" || risk === "decision") return undefined;
  return {
    kind: "allow",
    scope: offered.includes("allow_session") ? (verdict.scope ?? "once") : "once",
  };
}

/** The policy with what it may know, read again for every question to it. */
export type Judge = () => readonly [PermissionPolicy, PolicyContext];

export function requestBook(
  key: string,
  o: ManagerOptions,
  dispatch: (c: AgentCommand) => Promise<Settled>,
  interrupt: () => void,
  stopped: AbortSignal,
) {
  const pending = new Map<string, Pending>();
  /** One per request the engine still waits for, aborted as soon as it no longer does. */
  const wanted = new Map<string, AbortController>();
  const owned = (id: string) => o.ownsRequest?.(key, id) ?? false;

  /** The verdict, or undefined when the request is no longer wanted. */
  async function judge(
    request: AgentRequest,
    now: Judge,
    signal: AbortSignal,
  ): Promise<PolicyVerdict | undefined> {
    for (;;) {
      const [policy, ctx] = now();
      let verdict = unchecked;
      try {
        const answer = await withTimeout(
          Promise.resolve(policy(request, ctx)),
          o.policyTimeoutMs ?? POLICY_TIMEOUT_MS,
          { clock: o.clock, signal },
        );
        if (signal.aborted) return undefined;
        if (!answer.ok) throw new Error(answer.error.message);
        verdict = PolicyVerdictSchema.parse(answer.value);
      } catch (cause) {
        if (signal.aborted) return undefined;
        o.logger?.error("session.policy_failed", { key, err: cause });
      }
      // The person changed the mode while the policy was thinking, so its answer is about the old one.
      if (now()[1].settings.mode === ctx.settings.mode) return verdict;
    }
  }

  async function respond(p: Pending, d: Decision, by: DecidedBy): Promise<Settled> {
    if (p.by) return refused("unknown_request");
    const valid = checkDecision(p.request, d);
    if (!valid.ok) return { status: "refused", reason: "rejected", message: valid.error.message };
    p.by = by;
    const result = await dispatch({
      op: "respond",
      requestKey: p.request.requestKey,
      decision: valid.value,
    });
    if (result.status !== "ok") delete p.by;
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
    /**
     * Who decides: the policy, once its answer has reached the engine, or a person. Undefined when the engine
     * took the request back meanwhile, so that nobody is asked.
     */
    async open(request: AgentRequest, now: Judge): Promise<DecidedBy | undefined> {
      const p: Pending = { request };
      const id = request.requestKey;
      const signal = AbortSignal.any([stopped, wanted.get(id)?.signal ?? stopped]);
      try {
        const verdict =
          request.kind === "permission" && !signal.aborted
            ? await judge(request, now, signal)
            : undefined;
        if (signal.aborted) return undefined;
        pending.set(id, p);
        const decision = verdict && automatic(request, verdict);
        if (decision && !owned(id)) {
          const result = await respond(p, decision, "policy");
          if (result.status === "ok") return "policy";
        }
        if (signal.aborted) {
          pending.delete(id);
          return undefined;
        }
      } finally {
        wanted.delete(id);
      }
      const ms = o.requestTimeoutMs[request.kind];
      if (ms != null)
        p.cancel = o.clock.setTimeout(() => {
          void expire(p);
        }, ms);
      return "person";
    },
    reply(id: string, d: Decision, owner: boolean): Promise<Settled> {
      const p = pending.get(id);
      if (!p || (owner && !owned(id))) return Promise.resolve(refused("unknown_request"));
      if (!owner && owned(id)) return Promise.resolve(refused("rejected"));
      return respond(p, d, "person");
    },
    /** Undefined for a request that was never opened. */
    close(b: RequestClosedEvent): RequestClosedEvent | undefined {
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
