import { type Contract, defineContract } from "@keel-kit/contract-kit";
import type { LimitRule, RateLimiter, WhenFull } from "../rate-limiter.ts";

/** A rate limiter under test, made per case, with a way to let time pass on its clock. */
export interface RateLimiterSubject {
  /**
   * A fresh, empty limiter. `full` sets how many rule and key pairs it tracks and what it does when
   * they are all in use; only the key-cap cases pass it, and an implementation without a cap skips them.
   */
  readonly create: (full?: {
    readonly maxKeys: number;
    readonly whenFull: WhenFull;
  }) => RateLimiter;
  /** Lets ms pass on the limiter's clock. */
  readonly pass: (ms: number) => Promise<void>;
}

const rule = (name: string, key: string, limit: number, windowMs = 1_000): LimitRule => ({
  name,
  key,
  limit,
  windowMs,
});

const kindOf = (r: { ok: boolean; error?: { kind: string } }): string =>
  r.ok ? "ok" : (r.error?.kind ?? "");

export const rateLimiterContract: Contract<RateLimiterSubject> = defineContract<RateLimiterSubject>(
  "rate-limiter",
  [
    {
      name: "allows limit takes per window, then refuses with the rule and a wait within the window",
      async run({ create }, ctx) {
        const limiter = create();
        const rules = [rule("ip", "a", 2), rule("global", "all", 5)];
        ctx.equal(kindOf(await limiter.take(rules)), "ok", "first");
        ctx.equal(kindOf(await limiter.take(rules)), "ok", "second");
        const third = await limiter.take(rules);
        ctx.equal(third.ok ? undefined : third.error.rule, "ip", "refusing rule");
        const wait = third.ok ? -1 : third.error.retryAfterMs;
        ctx.equal(wait > 0 && wait <= 1_000, true, "retryAfterMs within the window");
      },
    },
    {
      name: "a refused take holds no slot in any of its rules",
      async run({ create }, ctx) {
        const limiter = create();
        const tight = rule("tight", "a", 1);
        const wide = rule("wide", "a", 2);
        ctx.equal(kindOf(await limiter.take([tight])), "ok", "tight taken");
        ctx.equal(kindOf(await limiter.take([tight, wide])), "rate_limited", "both refused");
        ctx.equal(kindOf(await limiter.take([wide])), "ok", "wide, first");
        ctx.equal(kindOf(await limiter.take([wide])), "ok", "wide, second");
      },
    },
    {
      name: "keys and rule names are counted apart",
      async run({ create }, ctx) {
        const limiter = create();
        ctx.equal(kindOf(await limiter.take([rule("ip", "a", 1)])), "ok", "ip a");
        ctx.equal(kindOf(await limiter.take([rule("ip", "b", 1)])), "ok", "ip b");
        ctx.equal(kindOf(await limiter.take([rule("user", "a", 1)])), "ok", "user a");
        ctx.equal(kindOf(await limiter.take([rule("ip", "a", 1)])), "rate_limited", "ip a again");
      },
    },
    {
      name: "refund gives back exactly the ticket's slots, once",
      async run({ create }, ctx) {
        const limiter = create();
        const rules = [rule("ip", "a", 2)];
        const first = await limiter.take(rules);
        ctx.equal(kindOf(await limiter.take(rules)), "ok", "second");
        ctx.equal(first.ok, true, "first");
        if (!first.ok) return;
        await limiter.refund(first.value);
        ctx.equal(kindOf(await limiter.take(rules)), "ok", "after the refund");
        await limiter.refund(first.value);
        ctx.equal(
          kindOf(await limiter.take(rules)),
          "rate_limited",
          "a second refund frees nothing",
        );
      },
    },
    {
      name: "a concurrent burst of N takes against limit L grants exactly L",
      async run({ create }, ctx) {
        const limiter = create();
        const rules = [rule("burst", "a", 7)];
        const all = await Promise.all(Array.from({ length: 30 }, () => limiter.take(rules)));
        ctx.equal(all.filter((r) => r.ok).length, 7, "granted");
      },
    },
    {
      name: "the retry instant never moves later, and a take succeeds once it has passed",
      async run({ create, pass }, ctx) {
        const limiter = create();
        const rules = [rule("ip", "a", 2)];
        await limiter.take(rules);
        await pass(300);
        await limiter.take(rules);
        const first = await limiter.take(rules);
        await pass(200);
        const second = await limiter.take(rules);
        const a = first.ok ? -1 : first.error.retryAfterMs;
        const b = second.ok ? -1 : second.error.retryAfterMs;
        ctx.equal(a > 0 && b > 0, true, "both refused");
        ctx.equal(b + 200 <= a, true, "the wait shrinks at least as fast as time passes");
        await pass(b);
        ctx.equal(kindOf(await limiter.take(rules)), "ok", "after retryAfterMs");
      },
    },
    {
      name: "when full, deny refuses a new key and keeps every tracked one",
      async run({ create, pass }, ctx) {
        const limiter = create({ maxKeys: 2, whenFull: "deny" });
        ctx.equal(kindOf(await limiter.take([rule("ip", "a", 1)])), "ok", "a");
        ctx.equal(kindOf(await limiter.take([rule("ip", "b", 1)])), "ok", "b");
        const c = await limiter.take([rule("ip", "c", 1)]);
        ctx.equal(kindOf(c), "rate_limited", "c refused");
        ctx.equal(kindOf(await limiter.take([rule("ip", "a", 1)])), "rate_limited", "a kept");
        await pass(c.ok ? 0 : c.error.retryAfterMs);
        ctx.equal(kindOf(await limiter.take([rule("ip", "c", 1)])), "ok", "c once a key emptied");
      },
    },
    {
      name: "when full, evict-oldest forgets the least recently taken key",
      async run({ create }, ctx) {
        const limiter = create({ maxKeys: 2, whenFull: "evict-oldest" });
        await limiter.take([rule("ip", "a", 1)]);
        await limiter.take([rule("ip", "b", 1)]);
        ctx.equal(kindOf(await limiter.take([rule("ip", "c", 1)])), "ok", "c evicts a");
        ctx.equal(kindOf(await limiter.take([rule("ip", "c", 1)])), "rate_limited", "c kept");
        ctx.equal(kindOf(await limiter.take([rule("ip", "a", 1)])), "ok", "a was forgotten");
      },
    },
  ],
);
