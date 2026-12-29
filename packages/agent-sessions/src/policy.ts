import type {
  AgentRequest,
  RequestKind,
  Risk,
  Settings,
  ToolFamily,
  ToolSelector,
} from "@keel-kit/agent-contract";

export type PolicyVerdict =
  | { verdict: "allow"; scope?: "once" | "session" }
  /** The model reads `message`. The chat shows `forPerson`, or words of its own without one. */
  | { verdict: "deny"; message: string; forPerson?: string }
  | { verdict: "ask" };
/** What the app declared about its own tool. */
export interface DeclaredTool {
  family?: ToolFamily;
  askFirst?: boolean;
}
export interface PolicyContext {
  key: string;
  cwd: string;
  settings: Settings;
  /** Absent for a tool the app did not supply. */
  declared?: DeclaredTool;
}
/**
 * Answers permission requests; questions and forms always go to the person. A deny counts at every risk, an
 * allow unless the engine rated the request `decision`.
 */
export type PermissionPolicy = (
  req: AgentRequest,
  ctx: PolicyContext,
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
/** One policy per mode id. An id without one goes to `otherwise`. */
export function byMode(
  map: Readonly<Record<string, PermissionPolicy>>,
  otherwise: PermissionPolicy,
): PermissionPolicy {
  const policies = new Map(Object.entries(map));
  return (req, ctx) => (policies.get(ctx.settings.mode ?? "") ?? otherwise)(req, ctx);
}

type ToolGroup = "looks" | "acts" | "confirms" | "web" | "foreign";
/** `askFirst` counts before the family, so a tool that reads but wants a confirmation gets one. */
function groupOf({ tool }: AgentRequest, { declared }: PolicyContext): ToolGroup {
  if (declared?.askFirst) return "confirms";
  // A connected service names its own tools, so its word that one only reads is no promise of the app.
  const family = declared ? declared.family : tool?.server === undefined ? tool?.family : undefined;
  if (family === "read" || family === "search") return "looks";
  if (declared) return "acts";
  return family === "web" ? "web" : "foreign";
}
const run: PolicyVerdict = { verdict: "allow" };
const ask: PolicyVerdict = { verdict: "ask" };
const readOnly: PolicyVerdict = {
  verdict: "deny",
  message: "Not run. This chat is in Read, which only looks things up. The mode can be changed.",
};
function standard(verdicts: Readonly<Record<ToolGroup, PolicyVerdict>>): PermissionPolicy {
  return (req, ctx) => verdicts[groupOf(req, ctx)];
}
/** Keel's rules by mode id: read, auto, full. */
export const standardPolicies: Readonly<Record<"read" | "auto" | "full", PermissionPolicy>> = {
  read: standard({
    looks: run,
    acts: readOnly,
    confirms: readOnly,
    web: ask,
    foreign: readOnly,
  }),
  auto: standard({ looks: run, acts: run, confirms: ask, web: ask, foreign: ask }),
  full: () => run,
};

/** Modes made by the host, in display order. The policy reads the current one from `ctx.settings.mode`. */
export interface SessionModes {
  readonly ids: readonly string[];
  readonly start: string;
}
/** Read, Auto and, only when asked for, Full. Spread it into the manager's options. */
export function standardModes(o: { full?: boolean } = {}): {
  modes: SessionModes;
  policy: PermissionPolicy;
} {
  const { full, ...usual } = standardPolicies;
  const policies = o.full ? { ...usual, full } : usual;
  return {
    modes: { ids: Object.keys(policies), start: "auto" },
    policy: byMode(policies, denyAll),
  };
}
