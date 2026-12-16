import type { AgentEventBody } from "@keel-kit/agent-contract";
import { type ModelStepMeter, StepMeterFailures } from "@keel-kit/agent-contract/messages";
import { createKeyedLane, type Json } from "@keel-kit/base";
import { err, ok } from "@keel-kit/result";
import {
  type Budget,
  type BudgetStatus,
  costOf,
  type Money,
  type PriceEntry,
  type PriceTable,
  priceFor,
  worstCase,
} from "./index.ts";

interface Common {
  budget: Budget;
  account(key: string): string | undefined;
  holdTtlMs: number;
}
const refused = () => err(StepMeterFailures.make("refused", "Cannot reserve model step"));
export function stepMeter(
  o: Common & { prices: PriceTable; charsPerToken: number; imageTokens: number },
): ModelStepMeter {
  const open = new Map<string, { key: string; account: string; price: PriceEntry }>();

  return {
    async beforeRequest({ turnId, step, context, request }) {
      try {
        const session = context?.["key"],
          account = typeof session === "string" ? o.account(session) : undefined,
          price = priceFor(o.prices, request.model);
        if (typeof session !== "string" || !account || !price) return refused();
        let images = 0;
        const inputChars = JSON.stringify(request, (_k, v: Json) => {
          if (
            v &&
            typeof v === "object" &&
            !Array.isArray(v) &&
            v["type"] === "image" &&
            v["source"]
          )
            images++;
          return v;
        }).length;
        const r = await o.budget.reserve(
          account,
          worstCase(
            price,
            { ...o, inputChars, images, maxOutputTokens: request.maxTokens },
            o.prices.currency,
          ),
          { ttlMs: o.holdTtlMs },
        );
        if (!r.ok) return refused();
        const ticket = r.value.holdId;
        open.set(ticket, { key: [session, turnId, step].join(":"), account, price });
        return ok({ ticket });
      } catch {
        return refused();
      }
    },
    async afterResponse(ticket, usage) {
      const entry = open.get(ticket);
      if (!entry) return;
      try {
        await o.budget.settle(ticket, {
          key: entry.key,
          account: entry.account,
          kind: "step",
          actual: usage ? costOf(entry.price, { usage }, o.prices.currency) : "unknown",
        });
        open.delete(ticket);
      } catch {
        /* Keep the ticket for a retry. */
      }
    },
  };
}
export function turnMeter(o: Common & { prices?: PriceTable; perTurnReserve: Money }) {
  const lane = createKeyedLane();
  const state = new Map<string, { id: string; account: string; turn?: string }>(),
    models = new Map<string, string>();
  return {
    admit(key: string): Promise<BudgetStatus | undefined> {
      return lane.run(key, async () => {
        const account = o.account(key);
        if (!account) return undefined;
        if (state.has(key)) return o.budget.status(account);
        const r = await o.budget.reserve(account, o.perTurnReserve, { ttlMs: o.holdTtlMs });
        if (!r.ok) return r.error.status;
        state.set(key, { account, id: r.value.holdId });
        return undefined;
      });
    },
    tap(key: string, bodies: readonly AgentEventBody[]): Promise<void> {
      return lane.run(key, async () => {
        for (const b of bodies) {
          if ((b.type === "session_ready" || b.type === "settings") && b.settings.model)
            models.set(key, b.settings.model);
          const s = state.get(key);
          if (s && b.type === "turn_started") s.turn = b.turnId;
          if (
            s &&
            (b.type === "session_exited" || (b.type === "turn_ended" && s.turn === b.turnId))
          ) {
            let actual: Money | "unknown" | "none" = s.turn ? "unknown" : "none";
            if (b.type === "turn_ended") {
              const p = o.prices && priceFor(o.prices, models.get(key) ?? "");
              if (b.costUsd !== undefined)
                actual = { currency: "USD", micros: Math.round(b.costUsd * 1e6) };
              else if (p && o.prices && b.usage)
                actual = costOf(p, { usage: b.usage }, o.prices.currency);
            }
            await o.budget.settle(s.id, {
              account: s.account,
              key: key + ":" + (s.turn ?? s.id),
              kind: "turn",
              actual,
            });
            state.delete(key);
          }
          if (b.type === "session_exited") models.delete(key);
        }
      });
    },
  };
}
