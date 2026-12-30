// The backend contract's roles, the subject a backend hands it per role, and which capability excuses a
// role. No contract-kit import: ./testing/backend builds its subjects from this file.
import type { IdSource, Json } from "@keel-kit/base";
import type { FakeClock } from "@keel-kit/base/testing/clock";
import type { AgentBackend, Capabilities, StartSpec } from "../backend.ts";
import { ISOLATION } from "../sets.ts";

/** The 23 roles of backendContract, each a scenario a backend must play. */
export const CONFORMANCE_ROLES: readonly [
  "plain_turn",
  "tool_auto",
  "permission_allow",
  "permission_deny",
  "permission_interrupt",
  "question",
  "answer_validation",
  "interrupt_mid_turn",
  "send_mid_turn",
  "interrupt_waiting",
  "crash_mid_turn",
  "resume",
  "resume_after_idle_stop",
  "mint_handle",
  "fork",
  "configure",
  "auth_required",
  "isolation_rejected",
  "inproc_tool",
  "recover_call",
  "per_turn_input",
  "notice_after_turn_end",
  "history",
] = [
  "plain_turn",
  "tool_auto",
  "permission_allow",
  "permission_deny",
  "permission_interrupt",
  "question",
  "answer_validation",
  "interrupt_mid_turn",
  "send_mid_turn",
  "interrupt_waiting",
  "crash_mid_turn",
  "resume",
  "resume_after_idle_stop",
  "mint_handle",
  "fork",
  "configure",
  "auth_required",
  "isolation_rejected",
  "inproc_tool",
  "recover_call",
  "per_turn_input",
  "notice_after_turn_end",
  "history",
];
export type ConformanceRole = (typeof CONFORMANCE_ROLES)[number];

/**
 * What a backend gives the contract for one role: the backend, the role's start spec and the fake clock
 * its timers run on. The contract builds BackendDeps from `clock` and `ids` (default: sequential ids).
 * The spec of `resume` and `fork` names a handle the backend can resume; the spec of `mint_handle` names the
 * handle to mint. For `inproc_tool`, `recover_call` and `per_turn_input` the contract adds the server
 * CONFORMANCE_SERVER to `spec.mcp.strict`.
 */
export interface BackendSubject {
  readonly backend: AgentBackend;
  readonly spec: StartSpec;
  readonly clock: FakeClock;
  readonly ids?: IdSource;
  /**
   * What the model was given so far as results of tool calls, in any form that keeps their text. `recover_call`
   * needs it, because no event shows what the model reads.
   */
  readonly toolResults?: () => readonly Json[];
}
export type BackendFactory = (role: ConformanceRole) => BackendSubject | Promise<BackendSubject>;

/** The in-process server and tool the contract serves in inproc_tool, recover_call and per_turn_input. */
export const CONFORMANCE_SERVER = "conformance";
export const CONFORMANCE_TOOL = "echo";

/**
 * Why `caps` excuse `role`, or undefined when the role applies. An excuse skips only the role's play of the
 * capability: the refusals a backend owes for what it lacks are general cases of backendContract, which
 * nothing excuses.
 */
export function excuse(role: ConformanceRole, caps: Capabilities): string | undefined {
  switch (role) {
    case "permission_allow":
    case "permission_deny":
    case "permission_interrupt":
      return caps.requestKinds.includes("permission")
        ? undefined
        : "capabilities.requestKinds lacks permission";
    case "crash_mid_turn":
      return caps.persistentProcess
        ? undefined
        : "capabilities.persistentProcess is false: there is no engine process to crash";
    case "question":
    case "answer_validation":
      return caps.requestKinds.includes("question")
        ? undefined
        : "capabilities.requestKinds lacks question";
    case "send_mid_turn":
    case "interrupt_waiting":
      return caps.midTurnSend === "none" ? "capabilities.midTurnSend is none" : undefined;
    case "mint_handle":
      return caps.mintHandle ? undefined : "capabilities.mintHandle is false";
    case "fork":
      return caps.fork ? undefined : "capabilities.fork is false";
    case "configure":
      return caps.commands.includes("configure")
        ? undefined
        : "capabilities.commands lacks configure";
    case "inproc_tool":
      return caps.mcpTransports.includes("inproc")
        ? undefined
        : "capabilities.mcpTransports lacks inproc";
    case "recover_call":
      return caps.recoversCalls ? undefined : "capabilities.recoversCalls is not set";
    case "per_turn_input":
      return caps.perTurn.length === 0 ? "capabilities.perTurn is empty" : undefined;
    case "history":
      return caps.history ? undefined : "capabilities.history is false";
    case "isolation_rejected":
      return ISOLATION.every((f) => caps.isolation.includes(f))
        ? "capabilities.isolation proves every field"
        : undefined;
    default:
      return undefined;
  }
}

/** The roles `caps` excuse, as contract-kit skips with their reasons. */
export function excusedRoles(caps: Capabilities): { case: ConformanceRole; reason: string }[] {
  return CONFORMANCE_ROLES.flatMap((role) => {
    const reason = excuse(role, caps);
    return reason === undefined ? [] : [{ case: role, reason }];
  });
}
