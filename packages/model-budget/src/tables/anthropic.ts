import { definePriceTable, type PriceTable } from "../index.ts";
export const anthropic: PriceTable = definePriceTable({
  currency: "USD",
  models: {
    "claude-sonnet-4-6": {
      tokens: { input: 3, cachedInput: 0.3, cacheWrite: 3.75, output: 15 },
      checkedAt: "2026-12-16",
      source: "https://platform.claude.com/docs/en/about-claude/pricing",
    },
  },
});
