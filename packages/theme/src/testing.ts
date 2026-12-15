import { type Contract, defineContract, runContract, type TestApi } from "@keel-kit/contract-kit";
import { MODES } from "@keel-kit/tokens";
import { FORMS } from "@keel-kit/ui-contracts";
import { projectWeb } from "./css.ts";
import { checkTheme, type Theme } from "./index.ts";
import { projectNative } from "./native.ts";

export { SAMPLE_BACKDROPS } from "./resolve.ts";

export interface ThemeSuite {
  themes: readonly Theme[];
  snapshot?(this: void, name: string, text: string): void;
}
export const themeContract: Contract<ThemeSuite> = defineContract<ThemeSuite>("theme", [
  {
    name: "every document passes all checks across forms and modes",
    run({ themes }, ctx) {
      ctx.equal(themes.length > 0, true, "themes supplied");
      for (const theme of themes) ctx.equal(checkTheme(theme), [], theme.id);
    },
  },
  {
    name: "web and native projections",
    run({ themes, snapshot }, ctx) {
      for (const t of themes) {
        const web = projectWeb(t);
        ctx.equal(web.css.length > 0, true, t.id);
        snapshot?.(t.id + ".css", web.css);
        for (const mode of MODES)
          for (const form of FORMS) {
            const native = projectNative(t, mode, form);
            ctx.equal(native.tokens.mode, mode, t.id);
            snapshot?.(
              [t.id, mode, form, "json"].join("."),
              JSON.stringify(native, null, 2) + "\n",
            );
          }
      }
    },
  },
]);
export function describeThemeConformance(make: () => ThemeSuite, api: TestApi): void {
  runContract(themeContract, make, api);
}
