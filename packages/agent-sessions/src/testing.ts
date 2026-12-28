import {
  type Contract,
  defineContract,
  type RunOptions,
  runContract,
  type TestApi,
} from "@keel-kit/contract-kit";
import type { SessionStore } from "./types.ts";
export const sessionStoreContract: Contract<SessionStore> = defineContract<SessionStore>(
  "session store",
  [
    {
      name: "a new key has no handle",
      async run(store, ctx) {
        ctx.equal(await store.load("empty"), undefined);
      },
    },
    {
      name: "saving a new handle replaces only that key and preserves snapshots",
      async run(store, ctx) {
        const record = { handle: "one" };
        await store.save("a", record);
        record.handle = "changed";
        const saved = await store.load("a");
        ctx.equal(saved, { handle: "one" });
        if (saved) saved.handle = "changed";
        ctx.equal(await store.load("a"), { handle: "one" });
        await store.save("b", { handle: "two" });
        await store.save("a", { handle: "three" });
        ctx.equal(await store.load("a"), { handle: "three" });
        ctx.equal(await store.load("b"), { handle: "two" });
      },
    },
    {
      name: "a handle stays provisional until a record without the mark replaces it",
      async run(store, ctx) {
        const record = { handle: "one", provisional: true, settings: { mode: "read" } } as const;
        await store.save("a", record);
        ctx.equal(await store.load("a"), record);
        await store.save("a", { handle: "one", settings: { mode: "read" } });
        ctx.equal(await store.load("a"), { handle: "one", settings: { mode: "read" } });
      },
    },
    {
      name: "the chosen settings stay with the handle until a record without them replaces it",
      async run(store, ctx) {
        const record = { handle: "one", settings: { model: "m", effort: "high", mode: "read" } };
        await store.save("a", record);
        record.settings.mode = "changed";
        const saved = { handle: "one", settings: { model: "m", effort: "high", mode: "read" } };
        ctx.equal(await store.load("a"), saved);
        await store.save("a", { handle: "two", settings: { mode: "auto" } });
        ctx.equal(await store.load("a"), { handle: "two", settings: { mode: "auto" } });
        await store.save("a", { handle: "two" });
        ctx.equal(await store.load("a"), { handle: "two" });
      },
    },
  ],
);
export function describeSessionStoreConformance(
  make: () => SessionStore | Promise<SessionStore>,
  api: TestApi,
  o?: RunOptions,
): void {
  runContract(sessionStoreContract, make, api, o);
}
