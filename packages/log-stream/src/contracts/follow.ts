// The follow contract: follow() and createLogFeed over any transport wired to the serve loop, through a
// dropped connection and a reset scope, on base's fake clock.
import type { BackoffPolicy } from "@keel-kit/base";
import { seededRandom } from "@keel-kit/base/testing/random";
import { type Contract, defineContract } from "@keel-kit/contract-kit";
import type { Change, TypedBody } from "@keel-kit/event-log";
import type { LogRow } from "@keel-kit/event-log/feed";
import { createLogFeed, type FollowOptions, follow } from "../follow.ts";
import type { LogTransport } from "../transport.ts";
import type { From } from "../wire.ts";
import {
  noteBody,
  SCOPE,
  seqOf,
  type TransportFactory,
  textOf,
  type World,
  world,
} from "./world.ts";

const POLICY: BackoffPolicy = { baseMs: 1_000, maxMs: 1_000, jitter: "none" };

/** The text a consumer assembles for one key: an entry's full value, then each delta's suffix. */
function assembled(changes: readonly Change[]): string {
  let text = "";
  for (const c of changes) {
    const t = String(textOf(c.kind === "entry" ? c.entry.body : c.body));
    text = c.kind === "entry" ? t : text + t;
  }
  return text;
}

/** The transport of the world, recording where each open started. */
function counted(w: World): { transport: LogTransport; opens: From[] } {
  const opens: From[] = [];
  return {
    opens,
    transport: {
      open(scope, from) {
        opens.push(from);
        return w.transport.open(scope, from);
      },
    },
  };
}

function options(w: World, transport: LogTransport, changes: Change[]): FollowOptions<TypedBody> {
  return {
    transport,
    scope: SCOPE,
    from: null,
    backoff: POLICY,
    clock: w.clock,
    random: seededRandom(1),
    onChanges: (c) => void changes.push(...c),
    onReset: () => {},
  };
}

export const followContract: Contract<TransportFactory> = defineContract<TransportFactory>(
  "log-stream follow",
  [
    {
      name: "extend text survives a drop mid-stream with no doubled text, also as createLogFeed rows",
      async run(make, ctx) {
        const w = await world(make, ctx);
        const extend = (text: string) =>
          w.log.write(SCOPE, [{ op: "extend", key: "k", field: "text", body: noteBody(text) }]);
        const changes: Change[] = [];
        const f = follow(options(w, w.transport, changes));
        ctx.onCleanup(() => f.close());
        const rows: LogRow<TypedBody>[] = [];
        const feed = createLogFeed<TypedBody>({
          transport: w.transport,
          scope: SCOPE,
          from: null,
          backoff: POLICY,
          clock: w.clock,
          random: seededRandom(2),
        });
        const cancel = feed.subscribe({
          onRows: (r) => void rows.push(...r),
          onReset: () => {},
          onPhase: () => {},
        });
        ctx.onCleanup(cancel);
        await extend("Hel");
        await w.until(() => f.phase === "live", "live");
        await extend("lo");
        await w.until(() => changes.length === 2 && rows.length === 2, "the delta");
        w.transport.dropAll();
        await extend(" world");
        await w.clock.advance(POLICY.baseMs);
        await w.until(
          () => f.phase === "live" && assembled(changes) === "Hello world" && rows.length === 3,
          "the rest after the reconnect",
        );
        ctx.equal(
          changes.map((c) => c.kind),
          ["entry", "delta", "delta"],
          "each suffix once",
        );
        ctx.equal(assembled(changes), "Hello world", "no doubled text");
        ctx.equal(rows.map((r) => textOf(r.body)).join(""), "Hello world", "feed rows");
      },
    },
    {
      name: "a drop after live waits one backoff delay, then resumes from its cursor",
      async run(make, ctx) {
        const w = await world(make, ctx);
        await w.note("a");
        await w.note("b");
        const { transport, opens } = counted(w);
        const changes: Change[] = [];
        const f = follow(options(w, transport, changes));
        ctx.onCleanup(() => f.close());
        await w.until(() => f.phase === "live", "live");
        const { epoch } = await w.log.head(SCOPE);
        w.transport.dropAll();
        await w.until(() => f.phase === "backing_off", "backing off");
        await w.clock.advance(POLICY.baseMs - 1);
        ctx.equal(opens.length, 1, "no reconnect before the delay");
        await w.clock.advance(1);
        await w.until(() => f.phase === "live", "live again");
        ctx.equal(opens, [null, { epoch, seq: 2 }], "reopened from the cursor");
        await w.note("c");
        await w.until(() => changes.length === 3, "the next write");
        ctx.equal(changes.map(seqOf), [1, 2, 3], "each seq once");
      },
    },
    {
      name: "a reset scope reconnects after one delay and onReset is awaited before the new epoch",
      async run(make, ctx) {
        const w = await world(make, ctx);
        await w.note("a");
        const { transport, opens } = counted(w);
        const changes: Change[] = [];
        const gate = Promise.withResolvers<void>();
        const resets: unknown[] = [];
        const f = follow({
          ...options(w, transport, changes),
          onReset: (r) => {
            resets.push(r);
            return gate.promise;
          },
        });
        ctx.onCleanup(() => f.close());
        await w.until(() => f.phase === "live", "live");
        await w.log.resetScope(SCOPE);
        await w.note("n");
        await w.until(() => f.phase === "backing_off", "backing off");
        ctx.equal(opens.length, 1, "no reconnect at once");
        await w.clock.advance(POLICY.baseMs);
        await w.until(() => resets.length === 1, "the reset");
        await w.settle();
        ctx.equal(Reflect.get(Object(resets[0]), "reason"), "epoch", "reset for the new epoch");
        ctx.equal(
          changes.map((c) => textOf(c.kind === "entry" ? c.entry.body : c.body)),
          ["a"],
          "held",
        );
        gate.resolve();
        await w.until(() => changes.length === 2, "the new epoch");
        ctx.equal(
          changes.map((c) => textOf(c.kind === "entry" ? c.entry.body : c.body)),
          ["a", "n"],
          "delivered after onReset",
        );
      },
    },
  ],
);
