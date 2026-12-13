// The transport contract: what a follower sees through any LogTransport wired to the serve loop. It runs
// over event-log's memory store and base's fake clock, with no sleeps.
import { type Contract, type ContractCase, defineContract } from "@keel-kit/contract-kit";
import type { From, ResetReason } from "../wire.ts";
import {
  authorizedScopes,
  MAX_REPLAY,
  noteBody,
  OTHER,
  open,
  SCOPE,
  type TransportFactory,
  textOf,
  type Watch,
  type World,
  world,
} from "./world.ts";

export type { TransportFactory, TransportUnderTest } from "./world.ts";

/** The text of each entry delivered in replay and live messages. */
function texts(x: Watch): unknown[] {
  return x.messages.flatMap((m) =>
    m.t === "replay" || m.t === "live"
      ? m.changes.map((c) => (c.kind === "entry" ? textOf(c.entry.body) : null))
      : [],
  );
}

const caughtUp = (x: Watch): boolean => x.messages.some((m) => m.t === "caughtUp");
const closedWith = (x: Watch) => x.messages.find((m) => m.t === "closed");

/** Refused either before streaming (an HTTP refusal) or by hello then closed with the reason. */
function refusedAs(x: Watch): string | undefined {
  if (x.end?.reason === "refused") return x.end.close;
  const c = closedWith(x);
  return c?.t === "closed" ? c.reason : undefined;
}

interface ResetRow {
  readonly reason: ResetReason;
  readonly replay: "full" | "none";
  /** Notes written before the follower opens. */
  readonly notes: number;
  /** Where the follower opens from. */
  readonly setup: (w: World) => Promise<From>;
  readonly name?: string;
}

const RESETS: readonly ResetRow[] = [
  {
    reason: "epoch",
    replay: "full",
    notes: 3,
    setup: async () => ({ epoch: "otherepoch", seq: 2 }),
  },
  {
    reason: "epoch",
    replay: "none",
    notes: 7,
    setup: async () => ({ epoch: "otherepoch", seq: 2 }),
  },
  {
    reason: "ahead",
    replay: "full",
    notes: 3,
    setup: async (w) => ({ epoch: (await w.log.head(SCOPE)).epoch, seq: 9 }),
  },
  {
    reason: "pruned",
    replay: "full",
    notes: 4,
    setup: async (w) => {
      await w.log.prune(SCOPE, { seq: 3 });
      return { epoch: (await w.log.head(SCOPE)).epoch, seq: 1 };
    },
  },
  {
    reason: "behind",
    replay: "none",
    notes: 8,
    setup: async (w) => ({ epoch: (await w.log.head(SCOPE)).epoch, seq: 1 }),
  },
  {
    name: "a follower from nothing on a scope above maxReplay resets as behind with replay none",
    reason: "behind",
    replay: "none",
    notes: MAX_REPLAY + 2,
    setup: async () => null,
  },
];

const resetCases: ContractCase<TransportFactory>[] = RESETS.map((row) => ({
  name: row.name ?? `a ${row.reason} cursor resets with replay ${row.replay}`,
  async run(make, ctx) {
    const w = await world(make, ctx);
    for (let i = 1; i <= row.notes; i++) await w.note(`n${i}`);
    const from = await row.setup(w);
    const head = await w.log.head(SCOPE);
    const x = open(w, ctx, SCOPE, from);
    await w.until(() => caughtUp(x), "caughtUp");
    const reset = x.messages.find((m) => m.t === "reset");
    ctx.equal(
      reset,
      {
        t: "reset",
        reason: row.reason,
        cursor: { epoch: head.epoch, seq: head.seq },
        replay: row.replay,
      },
      "reset",
    );
    const replayed = x.seqs();
    if (row.replay === "full") ctx.equal(replayed.length, head.size, "the whole scope replayed");
    else ctx.equal(replayed, [], "nothing replayed");
    ctx.equal(x.ts().at(-1), "caughtUp", "caughtUp ends it");
    ctx.equal(
      x.messages.at(-1),
      { t: "caughtUp", cursor: { epoch: head.epoch, seq: head.seq } },
      "caught up at the head",
    );
  },
}));

export const transportContract: Contract<TransportFactory> = defineContract<TransportFactory>(
  "log-stream transport",
  [
    {
      name: "hello comes first, then the replay and one caughtUp",
      async run(make, ctx) {
        const w = await world(make, ctx);
        for (const t of ["a", "b", "c"]) await w.note(t);
        const x = open(w, ctx, SCOPE, null);
        await w.until(() => caughtUp(x), "caughtUp");
        ctx.equal(x.messages[0], { t: "hello", wire: 1 }, "hello first");
        ctx.equal(authorizedScopes(w), [SCOPE], "authorize asked once, about the scope opened");
        ctx.equal(x.seqs(), [1, 2, 3], "replayed in seq order");
        await w.note("d");
        await w.until(() => x.ts().includes("live"), "a live frame");
        ctx.equal(x.ts().filter((t) => t === "caughtUp").length, 1, "one caughtUp");
        ctx.equal(x.seqs(), [1, 2, 3, 4], "the live write follows");
      },
    },
    {
      name: "a cursor resumes after it without a reset",
      async run(make, ctx) {
        const w = await world(make, ctx);
        for (const t of ["a", "b", "c"]) await w.note(t);
        const { epoch } = await w.log.head(SCOPE);
        const x = open(w, ctx, SCOPE, { epoch, seq: 1 });
        await w.until(() => caughtUp(x), "caughtUp");
        ctx.equal(x.ts().includes("reset"), false, "no reset");
        ctx.equal(x.seqs(), [2, 3], "only what follows the cursor");
      },
    },
    ...resetCases,
    {
      name: "live frames are buffered behind the replay",
      async run(make, ctx) {
        const w = await world(make, ctx);
        for (const t of ["a", "b"]) await w.note(t);
        const release = w.holdReads();
        const x = open(w, ctx, SCOPE, null);
        await w.until(() => w.heldReads() > 0, "the replay read");
        await w.note("c");
        await w.settle();
        ctx.equal(x.ts().includes("live"), false, "nothing live before caughtUp");
        release();
        await w.until(() => x.ts().includes("live"), "the buffered frame");
        const ts = x.ts();
        ctx.equal(ts.indexOf("caughtUp") < ts.indexOf("live"), true, `order ${ts.join(",")}`);
        ctx.equal(x.seqs(), [1, 2, 3], "each seq once, in order");
      },
    },
    {
      name: "'head' gives an immediate caughtUp",
      async run(make, ctx) {
        const w = await world(make, ctx);
        for (const t of ["a", "b"]) await w.note(t);
        const head = await w.log.head(SCOPE);
        const x = open(w, ctx, SCOPE, "head");
        await w.until(() => caughtUp(x), "caughtUp");
        ctx.equal(x.ts(), ["hello", "caughtUp"], "no replay");
        ctx.equal(
          x.messages[1],
          { t: "caughtUp", cursor: { epoch: head.epoch, seq: 2 } },
          "at the head",
        );
        await w.note("c");
        await w.until(() => x.ts().includes("live"), "a live frame");
        ctx.equal(x.seqs(), [3], "live only");
      },
    },
    {
      name: "a false revalidate closes it as revoked",
      async run(make, ctx) {
        const w = await world(make, ctx);
        const x = open(w, ctx, SCOPE, null);
        await w.until(() => caughtUp(x), "caughtUp");
        await w.clock.advance(1_000);
        ctx.equal(closedWith(x), undefined, "still open while valid");
        w.valid = false;
        await w.clock.advance(1_000);
        await w.until(() => closedWith(x) !== undefined, "closed");
        ctx.equal(closedWith(x), { t: "closed", reason: "revoked" }, "revoked");
        await w.until(() => x.ends.length > 0, "the end of the connection");
        await w.note("after");
        await w.settle();
        ctx.equal(x.messages.at(-1), { t: "closed", reason: "revoked" }, "nothing after closed");
        ctx.equal(x.ends, [{ reason: "dropped" }], "the connection ends once after closed");
      },
    },
    {
      name: "a dropped connection ends once as dropped and delivers nothing after",
      async run(make, ctx) {
        const w = await world(make, ctx);
        await w.note("a");
        const x = open(w, ctx, SCOPE, null);
        await w.until(() => caughtUp(x), "caughtUp");
        const before = x.messages.length;
        w.transport.dropAll();
        await w.until(() => x.ends.length > 0, "the end");
        await w.note("b");
        await w.settle();
        await w.settle();
        ctx.equal(x.ends, [{ reason: "dropped" }], "one end, as dropped");
        ctx.equal(x.messages.length, before, "nothing after the drop");
      },
    },
    {
      name: "a drop closes it as gone",
      async run(make, ctx) {
        const w = await world(make, ctx);
        await w.note("a");
        const x = open(w, ctx, SCOPE, null);
        await w.until(() => caughtUp(x), "caughtUp");
        await w.log.dropScope(SCOPE);
        await w.until(() => closedWith(x) !== undefined, "closed");
        ctx.equal(closedWith(x), { t: "closed", reason: "gone" }, "gone");
      },
    },
    {
      name: "a dropped scope refuses a new follower as gone",
      async run(make, ctx) {
        const w = await world(make, ctx);
        await w.note("a");
        await w.log.dropScope(SCOPE);
        const x = open(w, ctx, SCOPE, null);
        await w.until(() => refusedAs(x) !== undefined, "a refusal");
        ctx.equal(refusedAs(x), "gone", "gone");
        ctx.equal(x.seqs(), [], "nothing of the scope");
      },
    },
    ...(["unauthorized", "forbidden"] as const).map(
      (kind): ContractCase<TransportFactory> => ({
        name: `an authorize refusal (${kind}) closes as forbidden before anything is read`,
        async run(make, ctx) {
          const w = await world(make, ctx);
          await w.note("secret");
          w.refuse = kind;
          const x = open(w, ctx, SCOPE, null);
          await w.until(() => refusedAs(x) !== undefined, "a refusal");
          ctx.equal(refusedAs(x), "forbidden", "forbidden");
          ctx.equal(authorizedScopes(w), [SCOPE], "authorize asked about the scope opened");
          ctx.equal(x.seqs(), [], "nothing of the scope");
        },
      }),
    ),
    {
      name: "two subscriptions at once stay apart",
      async run(make, ctx) {
        const w = await world(make, ctx);
        await w.note("a1");
        await w.note("b1", OTHER);
        const a = open(w, ctx, SCOPE, null);
        const b = open(w, ctx, OTHER, null);
        await w.until(() => caughtUp(a) && caughtUp(b), "both caughtUp");
        await w.note("b2", OTHER);
        await w.note("a2");
        await w.until(
          () => a.ts().includes("live") && b.ts().includes("live"),
          "a live frame on each",
        );
        ctx.equal(texts(a), ["a1", "a2"], "first scope");
        ctx.equal(texts(b), ["b1", "b2"], "second scope");
        ctx.equal(authorizedScopes(w).toSorted(), [OTHER, SCOPE], "each scope authorized once");
      },
    },
    {
      name: "an ephemeral reaches a live follower",
      async run(make, ctx) {
        const w = await world(make, ctx);
        const x = open(w, ctx, SCOPE, null);
        await w.until(() => caughtUp(x), "caughtUp");
        w.log.publish(SCOPE, noteBody("typing"));
        await w.until(() => x.ts().includes("ephemeral"), "the ephemeral");
        ctx.equal(
          x.messages.find((m) => m.t === "ephemeral"),
          { t: "ephemeral", body: { type: "test.note", text: "typing" } },
          "ephemeral",
        );
      },
    },
    {
      name: "closing a connection stops its messages",
      async run(make, ctx) {
        const w = await world(make, ctx);
        const x = open(w, ctx, SCOPE, null);
        await w.until(() => caughtUp(x), "caughtUp");
        const before = x.messages.length;
        x.conn.close();
        await w.note("a");
        await w.settle();
        await w.settle();
        ctx.equal(x.messages.length, before, "nothing after close");
        ctx.equal(x.end, undefined, "no end reported after close");
      },
    },
  ],
);
