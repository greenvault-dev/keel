import { SAMPLE_SEEDS } from "@keel-kit/tokens/fixtures";
import { RECIPE_PRESETS } from "@keel-kit/ui-contracts";
import { defineTheme, THEME_VERSION, type Theme, type ThemeSet, themeSet } from "./index.ts";
export const paper: Theme<"paper"> = defineTheme({
  version: THEME_VERSION,
  id: "paper",
  label: "Paper",
  defaultMode: "system",
  tokens: SAMPLE_SEEDS,
  form: { phone: {}, desktop: { density: "compact", textSize: 16 } },
  material: {
    surfaces: {
      bar: "frost",
      sheet: "solid",
      popover: "solid",
      peek: "solid",
      menu: "hairline",
      drawer: "solid",
      notice: "solid",
      card: "solid",
      toolbar: "solid",
    },
    frost: { opacity: 0.9, blur: 16 },
  },
  recipes: RECIPE_PRESETS.rounded,
  icons: { stroke: "regular" },
  vocabulary: { stateForm: "word", labelCase: "sentence", factFace: "sans", timeStyle: "clock" },
});
export const ledger: Theme<"ledger"> = defineTheme({
  ...paper,
  id: "ledger",
  label: "Ledger",
  // Its buttons and bubbles have the corner of a field, so what is larger stays close to that.
  tokens: {
    ...SAMPLE_SEEDS,
    shape: { ...SAMPLE_SEEDS.shape, field: 8, row: 8, card: 10, surface: 14 },
  },
  recipes: RECIPE_PRESETS.ledger,
});
export const harnessThemes: ThemeSet<string> = themeSet(paper, ledger);
