import { defineTheme, THEME_VERSION, type Theme } from "@keel-kit/theme";
import { SAMPLE_SEEDS } from "@keel-kit/tokens/fixtures";
import { RECIPE_PRESETS } from "@keel-kit/ui-contracts";
export const paper: Theme = defineTheme({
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
export const ledger: Theme = defineTheme({
  ...paper,
  id: "ledger",
  label: "Ledger",
  recipes: RECIPE_PRESETS.ledger,
});
