import type {
  AgentRequest,
  RequestKind,
  Risk,
  Settings,
  ToolSelector,
} from "@keel-kit/agent-contract";

export type PolicyVerdict =
  | { verdict: "allow"; scope?: "once" | "session" }
  | { verdict: "deny"; message: string }
  | { verdict: "ask" };
export type PermissionPolicy = (
  req: AgentRequest,
  ctx: { key: string; cwd: string; settings: Settings },
) => PolicyVerdict | Promise<PolicyVerdict>;
export const denyAll: PermissionPolicy = () => ({ verdict: "deny", message: "Denied by policy" });
export function allowTools(
  sel: readonly ToolSelector[],
  otherwise: PermissionPolicy,
): PermissionPolicy {
  return (req, ctx) => {
    const t = req.tool;
    if (
      req.kind === "permission" &&
      t &&
      sel.some((s) =>
        "family" in s
          ? s.family === t.family
          : "name" in s
            ? s.name === t.name
            : t.family === "mcp" && s.mcpServer === t.server,
      )
    )
      return { verdict: "allow" };
    return otherwise(req, ctx);
  };
}
export function byRisk(
  map: Partial<Record<Risk, PolicyVerdict>>,
  otherwise: PermissionPolicy,
): PermissionPolicy {
  return (req, ctx) =>
    req.risk === undefined ? otherwise(req, ctx) : (map[req.risk] ?? otherwise(req, ctx));
}
export function askFor(
  kinds: readonly RequestKind[],
  otherwise: PermissionPolicy,
): PermissionPolicy {
  return (req, ctx) => (kinds.includes(req.kind) ? { verdict: "ask" } : otherwise(req, ctx));
}
/** The first decisive policy wins. With no decision the person is asked. */
export function firstOf(...policies: PermissionPolicy[]): PermissionPolicy {
  return async (req, ctx) => {
    for (const policy of policies) {
      const v = await policy(req, ctx);
      if (v.verdict !== "ask") return v;
    }
    return { verdict: "ask" };
  };
}
