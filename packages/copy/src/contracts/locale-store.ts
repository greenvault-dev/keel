// The LocaleStore contract. `make` must return an empty store.
import { type Contract, defineContract } from "@keel-kit/contract-kit";
import type { LocaleChoice, LocaleStore } from "../locale.ts";

export const localeStoreContract: Contract<LocaleStore> = defineContract<LocaleStore>(
  "locale-store",
  [
    {
      name: "an empty store loads null",
      async run(store, ctx) {
        ctx.equal(await store.load(), null, "load");
      },
    },
    {
      name: "a saved locale loads back",
      async run(store, ctx) {
        await store.save({ locale: "de" });
        ctx.equal(await store.load(), { locale: "de" }, "load");
      },
    },
    {
      name: "system loads back as system",
      async run(store, ctx) {
        await store.save({ locale: "system" });
        ctx.equal(await store.load(), { locale: "system" }, "load");
      },
    },
    {
      name: "a later save replaces the earlier one",
      async run(store, ctx) {
        await store.save({ locale: "de" });
        await store.save({ locale: "en-GB" });
        ctx.equal(await store.load(), { locale: "en-GB" }, "load");
      },
    },
    {
      name: "changing a saved or loaded object changes nothing stored",
      async run(store, ctx) {
        const saved: { locale: string } = { locale: "de" };
        await store.save(saved);
        saved.locale = "fr";
        const loaded: LocaleChoice | null = await store.load();
        if (loaded !== null) Reflect.set(loaded, "locale", "es");
        ctx.equal(await store.load(), { locale: "de" }, "load");
      },
    },
  ],
);
