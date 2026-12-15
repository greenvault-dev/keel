import { type AgentEventBody, DELTA_CHANNELS } from "@keel-kit/agent-contract";
import type { SinkOp } from "@keel-kit/event-log";

export function agentLogRoute(
  o: { deltas: "extend" | "publish" } = { deltas: "extend" },
): (body: AgentEventBody) => readonly SinkOp<AgentEventBody>[] {
  return (body) => {
    if (body.type === "item_delta")
      return o.deltas === "publish"
        ? [{ op: "publish", body }]
        : [{ op: "extend", key: body.itemId + "/" + body.channel, field: "text", body }];
    const ops: SinkOp<AgentEventBody>[] = [{ op: "append", body }];
    // Finals do not name a channel. Removing a missing key costs no sequence number.
    if (body.type === "item_final" && o.deltas === "extend")
      for (const channel of DELTA_CHANNELS)
        ops.push({ op: "remove", key: body.itemId + "/" + channel });
    return ops;
  };
}
