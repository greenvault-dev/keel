import type { JsonObject } from "@keel-kit/base";
import { seededRandom } from "@keel-kit/base/testing/random";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describeLogFeedConformance } from "@keel-kit/event-log/testing";
import { createLogFeed } from "../src/client.ts";
import { memoryTransport } from "../src/testing/transport.ts";
import { describeFollowConformance, describeTransportConformance } from "../src/testing.ts";
import type { ServerMessage } from "../src/wire.ts";
import { note, setup, sseFactory, sseRig, wsFactory } from "./support.ts";

describeTransportConformance(async (log, serve) => memoryTransport(log, serve), vitestApi, {
  label: "memoryTransport",
});
describeTransportConformance(sseFactory(), vitestApi, { label: "SSE" });
describeTransportConformance(sseFactory({ chunk: 1 }), vitestApi, {
  label: "SSE in 1-byte chunks",
});
describeTransportConformance(wsFactory, vitestApi, { label: "WebSocket" });

describeFollowConformance(async (log, serve) => memoryTransport(log, serve), vitestApi, {
  label: "memoryTransport",
});
describeFollowConformance(sseFactory(), vitestApi, { label: "SSE" });
describeFollowConformance(wsFactory, vitestApi, { label: "WebSocket" });

/** The highest seq a connection's messages cover. */
function covered(messages: readonly ServerMessage[]): number {
  let seq = -1;
  for (const m of messages) {
    if (m.t === "caughtUp") seq = Math.max(seq, m.cursor.seq);
    if (m.t === "live") seq = Math.max(seq, m.head);
    if (m.t === "replay")
      for (const c of m.changes) seq = Math.max(seq, c.kind === "entry" ? c.entry.seq : c.seq);
  }
  return seq;
}

describeLogFeedConformance(
  async () => {
    const s = await setup();
    const scope = "feed";
    const rig = sseRig(s.log, { ...s.serve, maxReplay: 1 });
    const feed = createLogFeed<JsonObject & { type: string }>({
      transport: rig.transport,
      scope,
      from: null,
      backoff: { baseMs: 10, maxMs: 100, jitter: "none" },
      clock: s.clock,
      random: seededRandom(1),
    });
    const open = () => rig.conns.findLast((c) => !c.closed);
    /** Resolves once the open connection covers seq and follow handed it on; at once with none open. */
    const delivered = async (seq: number): Promise<void> => {
      await s.until(() => {
        const c = open();
        return c === undefined || covered(c.messages) >= seq;
      }, `seq ${seq}`);
      await s.settle(2);
    };
    return {
      feed,
      async push(rows) {
        // Initial rows are live writes. Only the disconnected reset should exceed maxReplay.
        await delivered(0);
        for (const row of rows) {
          s.clock.set(row.at);
          const body = row.body;
          const text =
            typeof body === "object" && body !== null && !Array.isArray(body) ? body["text"] : null;
          if (typeof text !== "string") throw new Error("the feed contract pushes test.note rows");
          await s.log.write(scope, [{ op: "append", body: note(text) }]);
        }
        const last = rows.at(-1);
        if (last !== undefined) await delivered(last.seq);
      },
      async reset(mode) {
        const before = rig.conns.length;
        await s.log.resetScope(scope);
        // The server closes the live follower as unavailable; it reconnects after one backoff delay.
        await s.until(() => rig.conns.at(-1)?.closed === true, "the close");
        // Exceed maxReplay while disconnected. The next live write will be seq 3.
        if (mode?.replay === "none") {
          await s.log.write(scope, [
            { op: "append", body: note("outside window") },
            { op: "append", body: note("also outside window") },
          ]);
        }
        await s.clock.advance(10);
        await s.until(() => {
          const c = rig.conns.at(-1);
          return (
            rig.conns.length > before &&
            c !== undefined &&
            c.messages.some((m) => m.t === "caughtUp")
          );
        }, "the reset follower caught up");
        await s.settle(2);
      },
      async phase(p) {
        if (p === "replaying") {
          // Drop a live connection, so the follower goes back through replaying.
          await s.until(() => open()?.messages.some((m) => m.t === "caughtUp") === true, "live");
          const before = rig.conns.length;
          rig.dropAll();
          // A drop after live waits one backoff delay before it reconnects.
          await s.until(() => rig.conns.at(-1)?.closed === true, "the drop");
          await s.clock.advance(10);
          await s.until(
            () => rig.conns.length > before && (rig.conns.at(-1)?.messages.length ?? 0) > 0,
            "a new connection's hello",
          );
        } else if (p === "live")
          await s.until(
            () => rig.conns.at(-1)?.messages.some((m) => m.t === "caughtUp") === true,
            "caughtUp",
          );
        await s.settle(2);
      },
    };
  },
  vitestApi,
  { label: "createLogFeed over SSE" },
);
