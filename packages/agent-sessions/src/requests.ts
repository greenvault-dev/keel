import {
  type AgentCommand,
  type AgentRequest,
  checkDecision,
  type DecidedBy,
  type Decision,
  type RequestClosedEvent,
  type Settings,
  type Settled,
} from "@keel-kit/agent-contract";
import type { Cancel } from "@keel-kit/base";
import type { PermissionPolicy } from "./policy.ts";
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
    async open(
      request: AgentRequest,
      policy: PermissionPolicy,
      cwd: string,
      settings: Settings,
    ): Promise<void> {
      const p: Pending = { request };
      const id = request.requestKey;
      const verdict = await policy(request, { key, cwd, settings });
      pending.set(id, p);
      if (request.risk !== "decision" && !owned(id) && verdict.verdict !== "ask") {
        const decision: Decision =
          verdict.verdict === "allow"
            ? { kind: "allow", scope: verdict.scope ?? "once" }
            : request.offered.includes("deny")
              ? { kind: "deny", message: verdict.message }
              : { kind: "cancel" };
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
