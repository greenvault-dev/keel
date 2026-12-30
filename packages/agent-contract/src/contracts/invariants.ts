// checkEventInvariants: the rules every backend's event stream keeps, whatever the role.
import { type AgentEventBody, AgentEventBodySchema } from "../events.ts";
import { showPath } from "../schemas.ts";
import { type ItemKind, isTerminalToolStatus, type ToolStatus } from "../sets.ts";

interface ItemState {
  kind: ItemKind;
  final: boolean;
  status?: ToolStatus;
}

/**
 * Every rule the stream of one session breaks, as text; `[]` when it keeps them all. The stream is what one
 * AgentSession emitted, in order, from start to its session_exited (or to now).
 *
 * - Every body parses as an AgentEventBody.
 * - Only notice may come before the first session_ready; session_ready repeats only with a new handle (the
 *   fold reads the same handle again as a new session that ends the old one); a session_exited may end the stream at any point,
 *   and nothing follows it. There is at most one session_exited. It may leave a turn, requests and tools
 *   open: the transcript fold ends them (see applyEvents), so a backend need not close them first.
 * - Turns never nest: turn_started only when no turn is open, turn_ended only for the open turn. A completed
 *   turn has no reason.
 * - An item is opened once, before any delta, final, enrich or tool_update for it; nothing but enrich follows
 *   its item_final, and there is one item_final at most. The found result of a lost call is a second one (see
 *   ItemFinalEvent), and its item may belong to an earlier session. A status comes with every `lost`.
 * - tool_update only for a tool item; a tool's terminal status never changes, by a tool_update or a final.
 * - A prompt item carries its clientId, which no other prompt item of the stream carries; parentId names an opened tool item; an item's turnId is not a turn
 *   that has already ended.
 * - request keys are opened once; request_closed closes an open request once; a request's itemId names an
 *   opened item. A request opened during a turn is closed before that turn's turn_ended: once the turn has
 *   ended nothing can answer it (an interrupt closes it `cancelled`, by the backend). Only a request marked
 *   `subagent` may stay open, because its agent goes on.
 */
export function checkEventInvariants(bodies: readonly unknown[]): readonly string[] {
  const problems: string[] = [];
  const items = new Map<string, ItemState>();
  /** Open requests, each with the turn that was open when it opened. */
  const openRequests = new Map<string, string | undefined>();
  const seenRequests = new Set<string>();
  const endedTurns = new Set<string>();
  const clientIds = new Set<string>();
  let openTurn: string | undefined;
  let handle: string | undefined;
  let ready = false;
  let exited = false;
  bodies.forEach((raw, i) => {
    const at = `#${i}`;
    const parsed = AgentEventBodySchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue === undefined ? "" : showPath(issue.path);
      problems.push(
        `${at}: not an agent event body (${where === "" ? "" : `${where}: `}${issue?.message ?? "invalid"})`,
      );
      return;
    }
    const b: AgentEventBody = parsed.data;
    const say = (text: string): void => {
      problems.push(`${at} ${b.type}: ${text}`);
    };
    if (exited) say("follows session_exited");
    if (!ready && b.type !== "session_ready" && b.type !== "notice" && b.type !== "session_exited")
      say("comes before session_ready");
    const item = "itemId" in b ? items.get(b.itemId) : undefined;
    switch (b.type) {
      case "session_ready":
        if (b.handle === handle)
          say(`repeats handle ${b.handle}; it is re-emitted only when the handle changes`);
        handle = b.handle;
        ready = true;
        break;
      case "settings":
      case "notice":
        break;
      case "turn_started":
        if (openTurn !== undefined) say(`turn ${openTurn} is still open`);
        if (endedTurns.has(b.turnId)) say(`turn ${b.turnId} already ended`);
        openTurn = b.turnId;
        break;
      case "turn_ended":
        for (const [key, turnId] of openRequests)
          if (turnId === b.turnId)
            say(`request ${key} of turn ${b.turnId} is still open; close it before the turn ends`);
        if (openTurn !== b.turnId) say(`turn ${b.turnId} is not the open turn`);
        else openTurn = undefined;
        if (b.outcome === "completed" && b.reason !== undefined)
          say(`turn ${b.turnId} completed, yet it gives the reason ${b.reason}`);
        endedTurns.add(b.turnId);
        break;
      case "item_open":
        if (item !== undefined) {
          say(`item ${b.itemId} is opened twice`);
          break;
        }
        if (b.kind === "prompt" && b.clientId === undefined)
          say("a prompt item needs its clientId");
        if (b.kind === "prompt" && b.clientId !== undefined) {
          if (clientIds.has(b.clientId))
            say(
              `clientId ${b.clientId} already has a prompt item; a repeated send must be refused`,
            );
          clientIds.add(b.clientId);
        }
        if (b.parentId !== undefined && items.get(b.parentId)?.kind !== "tool")
          say(`parent ${b.parentId} is not an opened tool item`);
        if (b.turnId !== undefined && endedTurns.has(b.turnId))
          say(`turn ${b.turnId} already ended`);
        items.set(b.itemId, { kind: b.kind, final: false });
        break;
      case "item_delta":
        if (item === undefined) say(`item ${b.itemId} is not open`);
        else if (item.final) say(`item ${b.itemId} already has its final`);
        break;
      case "item_final":
        if (b.lost && b.status !== "cancelled") {
          if (b.status !== "completed" && b.status !== "failed")
            say(`the found result of item ${b.itemId} is neither completed nor failed`);
          if (item?.final === false)
            say(`item ${b.itemId} was not lost before its result was found`);
        } else if (item === undefined) say(`item ${b.itemId} is not open`);
        else {
          if (item.final) say(`item ${b.itemId} already has its final`);
          if (b.status !== undefined) {
            if (item.kind !== "tool") say(`item ${b.itemId} is not a tool but has a status`);
            if (
              item.status !== undefined &&
              isTerminalToolStatus(item.status) &&
              b.status !== item.status
            )
              say(`tool ${b.itemId} moves from ${item.status} to ${b.status}`);
            item.status = b.status;
          }
          item.final = true;
        }
        break;
      case "item_enrich":
        if (item === undefined) say(`item ${b.itemId} is not open`);
        break;
      case "tool_update":
        if (item === undefined) say(`item ${b.itemId} is not open`);
        else if (item.kind !== "tool") say(`item ${b.itemId} is not a tool`);
        else if (item.final) say(`item ${b.itemId} already has its final`);
        else {
          if (
            item.status !== undefined &&
            isTerminalToolStatus(item.status) &&
            b.status !== item.status
          )
            say(`tool ${b.itemId} moves from ${item.status} to ${b.status}`);
          item.status = b.status;
        }
        break;
      case "request_open": {
        const key = b.request.requestKey;
        if (seenRequests.has(key)) say(`request ${key} is opened twice`);
        seenRequests.add(key);
        openRequests.set(key, b.request.subagent ? undefined : openTurn);
        if (b.request.itemId !== undefined && !items.has(b.request.itemId))
          say(`request ${key} names item ${b.request.itemId}, which is not open`);
        break;
      }
      case "request_closed":
        if (!openRequests.delete(b.requestKey)) say(`request ${b.requestKey} is not open`);
        break;
      case "session_exited":
        exited = true;
        break;
    }
  });
  return problems;
}
