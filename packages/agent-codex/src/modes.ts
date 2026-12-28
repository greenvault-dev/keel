// Codex's modes: the one table between a mode token and approval policy, sandbox and collaboration mode.
import type { Settings } from "@keel-kit/agent-contract";
import type { Json, JsonObject } from "@keel-kit/base";
import { record, string } from "./protocol.ts";

export type CodexMode = "plan" | "read-only" | "auto" | "full-access";
interface Access {
  approvalPolicy: string;
  /** The permission profile that sets the sandbox. */
  permissions: string;
  /** The type of the sandbox the engine reports. */
  sandbox: string;
  collaboration: string;
}
const reading: Access = {
  approvalPolicy: "on-request",
  permissions: ":read-only",
  sandbox: "readOnly",
  collaboration: "default",
};
/**
 * In display order, the strictest first. A sandbox policy sent in place of the profile holds too, but a resumed
 * thread comes back without a workspace-write one and takes the sandbox of the person's own settings, which can
 * be full access.
 */
const MODES: Readonly<Record<CodexMode, Access>> = {
  plan: { ...reading, collaboration: "plan" },
  "read-only": reading,
  auto: { ...reading, permissions: ":workspace", sandbox: "workspaceWrite" },
  "full-access": {
    ...reading,
    approvalPolicy: "never",
    permissions: ":danger-full-access",
    sandbox: "dangerFullAccess",
  },
};
/** The token of a combination no mode describes. It can be read, never set. */
export const CUSTOM: string = "custom";
/** The engine's mode without checks, offered only on request. */
export const UNCHECKED: CodexMode = "full-access";
/** The mode a session goes to instead, and the one after it when a workspace of the whole disk makes that custom. */
export const SAFE: CodexMode = "auto";
export const SAFEST: CodexMode = "read-only";

function isMode(v: string): v is CodexMode {
  return Object.hasOwn(MODES, v);
}
/** The tokens a session offers. `presets` is the engine's answer to collaborationMode/list. */
export function offeredModes(presets: Json | undefined, unrestricted = false): CodexMode[] {
  const listed = record(presets)["data"];
  const plan = Array.isArray(listed) && listed.some((p) => record(p)["mode"] === "plan");
  return Object.keys(MODES)
    .filter(isMode)
    .filter((m) => (m === "plan" ? plan : m !== UNCHECKED || unrestricted));
}

export interface ThreadState {
  settings: Settings;
  /**
   * Has no sandbox and does not ask before each command, whatever the collaboration mode. With approval on
   * request the engine then runs what it likes without asking, and only `untrusted` still asks.
   */
  unchecked: boolean;
}
/** Reads the reply of thread/start, resume or fork, and the settings of thread/settings/updated. */
export function threadState(v: JsonObject): ThreadState {
  const policy = record(v["sandboxPolicy"] ?? v["sandbox"]);
  const approval = string(v["approvalPolicy"]);
  const roots = policy["writableRoots"];
  // Read-only with network access can still send, and a workspace of the whole disk has no outside to ask about.
  const sandbox =
    (policy["type"] === "readOnly" && policy["networkAccess"] === true) ||
    (Array.isArray(roots) && roots.includes("/"))
      ? ""
      : string(policy["type"]);
  const collaboration = string(record(v["collaborationMode"])["mode"]) || "default";
  const mode = Object.entries(MODES).find(
    ([, m]) =>
      m.approvalPolicy === approval && m.sandbox === sandbox && m.collaboration === collaboration,
  )?.[0];
  const model = string(v["model"]);
  const effort = string(v["effort"] ?? v["reasoningEffort"]);
  return {
    settings: {
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      mode: mode ?? CUSTOM,
    },
    unchecked: sandbox === MODES[UNCHECKED].sandbox && approval !== "untrusted",
  };
}

/**
 * Whether the engine took a change of a thread. Its workspace profile keeps the person's own writable roots, so
 * `auto` can end as custom.
 */
export function took({ settings, unchecked }: ThreadState, change: Settings): boolean {
  const { mode, ...rest } = change;
  const kept = mode === "auto" && settings.mode === CUSTOM && !unchecked;
  return !difference(settings, kept ? rest : change);
}
/** What `wanted` changes about `now`, or undefined when nothing. */
export function difference(now: Settings, wanted: Settings): Settings | undefined {
  const { model, effort, mode } = wanted;
  const changed: Settings = {
    ...(model && model !== now.model ? { model } : {}),
    ...(effort && effort !== now.effort ? { effort } : {}),
    ...(mode && mode !== now.mode ? { mode } : {}),
  };
  return Object.keys(changed).length ? changed : undefined;
}
/** The fields of thread/settings/update for a change of the settings `now`. */
export function updateParams(change: Settings, now: Settings): JsonObject {
  const { model, effort, mode } = change;
  if (!mode || !isMode(mode)) return { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
  const { approvalPolicy, permissions, collaboration } = MODES[mode];
  return {
    approvalPolicy,
    permissions,
    // The collaboration mode carries model and effort and overrides both. Without instructions the engine
    // uses its own for the mode.
    collaborationMode: {
      mode: collaboration,
      settings: {
        model: model ?? now.model ?? "",
        reasoning_effort: effort ?? now.effort ?? null,
        developer_instructions: null,
      },
    },
  };
}
