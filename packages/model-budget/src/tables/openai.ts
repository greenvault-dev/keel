import { definePriceTable, type PriceTable } from "../index.ts";
export const openai: PriceTable = definePriceTable({
  currency: "USD",
  models: {
    "gpt-5.4-mini": {
      tokens: { input: 0.75, cachedInput: 0.075, output: 4.5 },
      checkedAt: "2026-12-16",
      source: "https://developers.openai.com/api/docs/models/gpt-5.4-mini",
    },
  },
});
