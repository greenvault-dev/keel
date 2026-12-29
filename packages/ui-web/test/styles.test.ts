import { readFileSync } from "node:fs";
import { LAYER_ORDER } from "@keel-kit/theme/web";
import { PRIMITIVE_IDS, RECIPE_VALUES, recipeAttributeName } from "@keel-kit/ui-contracts";
import { parse } from "postcss";
import { expect, it } from "vitest";

const css = parse(readFileSync(new URL("../src/styles.css", import.meta.url), "utf8"));
it("keeps selectors inside the renderer and all rules in declared layers", () => {
  const layers = LAYER_ORDER.slice(7, -1).split(", ");
  css.walkRules((rule) => {
    const parent = rule.parent;
    if (parent?.type !== "atrule" || parent.name !== "layer") throw new Error(rule.selector);
    expect(layers).toContain(parent.params);
    for (const selector of rule.selectors) {
      expect(selector).toMatch(/^\.ui-/);
      expect(
        selector
          .replaceAll(":not([hidden])", "")
          // What stands in the brackets of these two has to belong to the renderer as well.
          .replaceAll(/:(?:has|not)\(([^()]*)\)/g, "$1")
          .replaceAll(/\.ui-[a-z-]+|\[data-[a-z-]+="[^"]+"\]|::?[a-z-]+|[\s>*+~,]/g, ""),
      ).toBe("");
    }
  });
});
it("uses theme variables for visual values", () => {
  css.walkDecls((d) => {
    expect(d.value).not.toMatch(/#[\da-f]{3}|\b(?:rgb|hsl|oklch)a?\(|var\((?!--ui-)/i);
    if (
      /^(?:color|background(?:-color)?|font(?:-size|-family|-weight)?|box-shadow|border-radius|gap|padding|opacity|line-height)$/.test(
        d.prop,
      ) &&
      !["inherit", "transparent"].includes(d.value)
    )
      expect(d.value, d.prop).toContain("var(--ui-");
  });
});
it("assigns each recipe pick one rule", () => {
  const selectors: string[] = [];
  css.walkRules((r) => {
    if (r.parent?.type === "atrule" && r.parent.params === "ui.recipes") selectors.push(r.selector);
  });
  for (const id of PRIMITIVE_IDS)
    for (const [param, values] of Object.entries(RECIPE_VALUES[id]))
      for (const value of values) {
        const prefix = ".ui-" + id + "[" + recipeAttributeName(param) + '="' + value + '"]';
        expect(
          selectors.filter((s) => s.startsWith(prefix)),
          prefix,
        ).toHaveLength(1);
      }
});
