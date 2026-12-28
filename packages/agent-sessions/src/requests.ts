import {
  type AgentCommand,
  type AgentRequest,
  checkDecision,
  type DecidedBy,
  type Decision,
  type RequestClosedEvent,
  type Settled,
  type StartSpec,
  type ToolCall,
} from "@keel-kit/agent-contract";
import type { Cancel } from "@keel-kit/base";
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

export function requestBook(
  key: string,
  o: ManagerOptions,
  dispatch: (c: AgentCommand) => Promise<Settled>,
  interrupt: () => void,
) {
  const pending = new Map<string, Pending>();
  const owned = (id: string) => o.ownsRequest?.(key, id) ?? false;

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
    get size(): number {
      return pending.size;
    },
    async open(request: AgentRequest, policy: PermissionPolicy, ctx: PolicyContext): Promise<void> {
      const p: Pending = { request };
      const id = request.requestKey;
      const decision =
        request.kind === "permission" ? automatic(request, await policy(request, ctx)) : undefined;
      pending.set(id, p);
      if (decision && !owned(id)) {
        const result = await respond(p, decision, "policy");
        if (result.status === "ok") return;
      }
      const ms = o.requestTimeoutMs[request.kind];
      if (ms != null)
        p.cancel = o.clock.setTimeout(() => {
          void expire(p);
        }, ms);
    },
    reply(id: string, d: Decision, owner: boolean): Promise<Settled> {
      const p = pending.get(id);
      if (!p || (owner && !owned(id))) return Promise.resolve(refused("unknown_request"));
      if (!owner && owned(id)) return Promise.resolve(refused("rejected"));
      return respond(p, d, "person");
    },
    close(b: RequestClosedEvent): RequestClosedEvent {
      const p = pending.get(b.requestKey);
      p?.cancel?.();
      pending.delete(b.requestKey);
      return { ...b, by: p?.by ?? b.by ?? "backend", how: p?.expired ? "expired" : b.how };
    },
    clear(): RequestClosedEvent[] {
      return Array.from(pending.keys(), (requestKey) =>
        this.close({ type: "request_closed", requestKey, how: "expired", by: "backend" }),
      );
    },
  };
}
