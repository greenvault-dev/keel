// What a session leaves open when it ends, and the end of the chats whose app died before it could write one.
import {
  type AgentEventBody,
  type ItemFinalEvent,
  type ItemOpenEvent,
  isTerminalToolStatus,
  type TurnEndedEvent,
} from "@keel-kit/agent-contract";
import {
  applyEvents,
  emptyTranscript,
  type ItemRequest,
  neverRan,
} from "@keel-kit/agent-contract/transcript";
import type { EventLog, Sink } from "@keel-kit/event-log";

export type { ItemRequest };

/** The end of an item that nobody finishes any more. A message that still waited goes back to the person, and a call
 * that may have run is lost. */
export function endOfItem(
  { itemId, kind, delivery, text }: Pick<ItemOpenEvent, "itemId" | "kind" | "delivery" | "text">,
  requests: Iterable<ItemRequest>,
): ItemFinalEvent {
  if (kind === "tool")
    return {
      type: "item_final",
      itemId,
      status: "cancelled",
      ...(neverRan(requests, itemId) ? {} : { lost: true }),
    };
  if (kind === "prompt")
    return {
      type: "item_final",
      itemId,
      delivery: delivery === "queued" ? "withdrawn" : "failed",
    };
  return { type: "item_final", itemId, text: text ?? "" };
}
/** The end of an answer whose host or engine went away. */
export const lostTurn = (turnId: string): TurnEndedEvent => ({
  type: "turn_ended",
  turnId,
  outcome: "failed",
  reason: "lost",
});

export interface EndUnfinishedOptions {
  log: Pick<EventLog, "read">;
  /** The chats to look at: every key the app's session store holds. */
  keys: Iterable<string> | AsyncIterable<string>;
  /** As in ManagerOptions. */
  sinkFor(this: void, key: string): Sink<AgentEventBody>;
}
/**
 * Writes the end of every chat that a dead process left without one: open requests expire, open tools are cancelled,
 * and `lost` where they may have run. Messages that waited go back to the person, and the answer ends with the reason
 * `lost`, which reads as interrupted. Call it when the app starts, before any manager serves these chats. A chat that ended properly is left
 * alone, so a second call writes nothing.
 */
export async function endUnfinished({ log, keys, sinkFor }: EndUnfinishedOptions): Promise<void> {
  for await (const key of keys) {
    let chat = emptyTranscript(),
      more = true;
    while (more) {
      const page = await log.read(key, chat.head, { limit: 500, maxBytes: 1_000_000 });
      chat = applyEvents(chat, page.entries);
      ({ more } = page);
    }
    const running = chat.phase !== "dormant" && chat.phase !== "failed";
    const ends: AgentEventBody[] = [];
    for (const [requestKey, { state }] of chat.requests)
      if (state === "open")
        ends.push({ type: "request_closed", requestKey, how: "expired", by: "backend" });
    for (const item of chat.items.values()) {
      // A prompt that was read has no final. The transcript has cancelled the tools of an older session itself.
      const waits = item.kind === "prompt" && item.delivery === "queued";
      const open =
        item.kind === "tool"
          ? item.status === undefined || !isTerminalToolStatus(item.status)
          : item.kind !== "prompt" && item.kind !== "boundary" && running;
      if (!item.final && (waits || open)) ends.push(endOfItem(item, chat.requests.values()));
    }
    if (chat.openTurn !== undefined) ends.push(lostTurn(chat.openTurn));
    if (running) ends.push({ type: "session_exited", reason: "crashed", resumable: true });
    if (!ends.length) continue;
    const { status } = await sinkFor(key).write(ends);
    if (status !== "landed") throw new Error(`The end of ${key} did not land`);
  }
}
