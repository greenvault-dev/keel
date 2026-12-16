import { type Contract, defineContract, runContract, type TestApi } from "@keel-kit/contract-kit";
import { scaffoldTheme, type ThemeStore } from "./store.ts";
export const themeStoreContract: Contract<ThemeStore> = defineContract<ThemeStore>("theme-store", [
  {
    name: "round trip, refuse broken revisions, read history newest first",
    async run(s, c) {
      const doc = scaffoldTheme("sample", "ledger");
      c.equal(await s.load(doc.id), null);
      c.equal((await s.save(doc)).ok, true);
      c.equal((await s.load(doc.id))?.doc, doc);
      c.equal((await s.save({ ...doc, label: "" })).ok, false);
      c.equal((await s.save({ ...doc, label: "Next" }, "note")).ok, true);
      c.equal(
        (await s.list()).map((t) => t.label),
        ["Next"],
      );
      if (s.history)
        c.equal(
          (await s.history(doc.id)).map((t) => t.doc.note),
          ["note", undefined],
        );
    },
  },
]);
export function describeThemeStoreConformance(
  make: () => ThemeStore | Promise<ThemeStore>,
  api: TestApi,
): void {
  runContract(themeStoreContract, make, api);
}
