// Shared pieces of the contracts: the test body types, store configuration and explicit signals.
import { type FakeClock, fakeClock } from "@keel-kit/base/testing/clock";
import type { CaseContext } from "@keel-kit/contract-kit";
import { z } from "zod";
import { composeVersionOf, defineEventTypes, type EventTypeRegistry } from "../registry.ts";
import type { Entry, StoreConfig, TypedBody } from "../types.ts";

const testTypes: {
  "test.note": z.ZodObject<{ type: z.ZodLiteral<"test.note">; text: z.ZodString }>;
} = {
  "test.note": z.object({ type: z.literal("test.note"), text: z.string() }),
};

/** The body types every contract writes. */
export const contractEventTypes: EventTypeRegistry<typeof testTypes> = defineEventTypes({
  prefix: "test.",
  version: 1,
  types: testTypes,
});

export interface Note extends TypedBody {
  type: "test.note";
  text: string;
}

export const note = (text: string): Note => ({ type: "test.note", text });

/** The configuration a contract hands the implementation's factory: a fake clock and the test types. */
export function contractConfig(): { cfg: StoreConfig<TypedBody>; clock: FakeClock } {
  const clock = fakeClock({ now: 1_000 });
  return { cfg: { clock, versionOf: composeVersionOf(contractEventTypes) }, clock };
}

export const ALL = { limit: 10_000, maxBytes: 100_000_000 } as const;

/** An entry with its optional fields only when present, for deep comparison across stores. */
export function plain(e: Entry<unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { seq: e.seq, pos: e.pos, at: e.at, v: e.v, body: e.body };
  if (e.key !== undefined && e.key !== null) out["key"] = e.key;
  if (e.rev !== undefined && e.rev !== null) out["rev"] = e.rev;
  if (e.field !== undefined && e.field !== null) out["field"] = e.field;
  return out;
}

export interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(v: T): void;
}

export function deferred<T = void>(): Deferred<T> {
  const { promise, resolve } = Promise.withResolvers<T>();
  return { promise, resolve };
}

/** Resolves once `ready()` holds, re-checked on every `check()`; rejects when the case is aborted. */
export function until(
  ctx: CaseContext,
  ready: () => boolean,
  check: Set<() => void>,
): Promise<void> {
  if (ready()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const probe = (): void => {
      if (!ready()) return;
      check.delete(probe);
      resolve();
    };
    check.add(probe);
    ctx.signal.addEventListener("abort", () => reject(new Error("case aborted while waiting")), {
      once: true,
    });
  });
}
