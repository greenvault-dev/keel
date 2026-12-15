import type { Hit, Rule, SourceFile } from "@keel-kit/guards";
import {
  CONTRACTS,
  isPrimitiveId,
  RECIPE_VALUES,
  recipeAttributeName,
} from "@keel-kit/ui-contracts";
import { type ChildNode, type Node, parse, type Root } from "postcss";
import stylelint, { type Plugin, type RuleBase } from "stylelint";
import type { UiProfile } from "./index.ts";
import { UI_LEDGER_REASONS } from "./index.ts";

const plants = {
  "contract-selectors-only": ".ad-hoc { display: grid }",
  "token-values-only": "[data-primitive=button] { color: red }",
  "placement-only": ".item { background: var(--ui-color-bg) }",
  "layer-required": "[data-primitive=row] { display: flex }",
};
export type StyleRuleId = keyof typeof plants;
const ids = Object.keys(plants).filter((id): id is StyleRuleId => Object.hasOwn(plants, id));
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- one entry per key of plants.
export const stylePlants: Readonly<Record<StyleRuleId, SourceFile>> = Object.fromEntries(
  ids.map((id) => [id, { path: "fixture/view.css", text: plants[id] }]),
) as Record<StyleRuleId, SourceFile>;

function layered(node: ChildNode): boolean {
  let parent: Node["parent"] = node.parent;
  while (parent) {
    if (parent.type === "atrule" && "name" in parent && parent.name === "layer") return true;
    parent = parent.parent;
  }
  return false;
}

function contractSelector(s: string): boolean {
  const primitive =
    /\[data-primitive\s*=\s*["']?([\w-]+)["']?\]/u.exec(s)?.[1] ?? /\.ui-([\w-]+)/u.exec(s)?.[1];
  if (
    !isPrimitiveId(primitive) ||
    [...s.matchAll(/\.ui-([\w-]+)/gu)].some((match) => !isPrimitiveId(match[1]))
  )
    return false;
  const contract = CONTRACTS[primitive];
  const allowed = new Map<string, readonly string[]>([
    ["data-primitive", [primitive]],
    ["data-state", contract.states],
    ["data-size", contract.sizes],
    ["data-part", []],
    ...Object.entries(RECIPE_VALUES[primitive]).map(([key, v]): [string, readonly string[]] => [
      recipeAttributeName(key),
      v,
    ]),
  ]);
  if (contract.axis) allowed.set(recipeAttributeName(contract.axis), contract.variants);
  for (const [, key, value] of s.matchAll(/\[(data-[\w-]+)(?:[~|^$*]?=\s*["']?([\w-]+))?/gu)) {
    if (!key) continue;
    const values = allowed.get(key);
    if (!values || (value && values.length && !values.includes(value))) return false;
  }
  const rest = s.replace(
    /\.ui-[\w-]+|\[data-[\w-]+(?:[~|^$*]?=\s*(?:"[^"]*"|'[^']*'|[\w-]+))?\]|::?[\w-]+/gu,
    "",
  );
  return /^[\s>+~()&]*$/u.test(rest);
}

const placement =
  /^(?:display|position|inset(?:-.+)?|top|left|right|bottom|z-index|order|align-.+|justify-.+|place-.+|flex(?:-.+)?|grid(?:-.+)?|(?:min-|max-)?(?:width|height|inline-size|block-size)|margin(?:-.+)?|padding(?:-.+)?|(?:row-|column-)?gap|overflow(?:-[xy])?)$/u;
const paint =
  /^(?:color|background(?:-.+)?|(?:box|text)-shadow|font(?:-.+)?|line-height|letter-spacing|(?:border|outline)(?:-.+)?|fill|stroke|opacity|transition(?:-.+)?|animation-duration|backdrop-filter)$/u;
const fixed =
  /(?:#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|lab|color)\(|\b\d+(?:\.\d+)?(?:px|rem|em|pt|ms)\b)/iu;
function check(root: Root, id: StyleRuleId, report: (n: ChildNode) => void): void {
  root.walk((n) => {
    if (
      n.type === "rule" &&
      id === "contract-selectors-only" &&
      !n.selectors.every(contractSelector)
    )
      report(n);
    if (n.type !== "decl") return;
    if (id === "layer-required" && !layered(n)) report(n);
    if (id === "placement-only" && !placement.test(n.prop)) report(n);
    if (id === "token-values-only") {
      const value = n.value.trim();
      const keyword =
        /^(?:0|none|inherit|initial|unset|transparent|currentColor|normal|solid|auto)$/iu.test(
          value,
        );
      if (
        fixed.test(value) ||
        /var\(\s*--(?!ui-)/u.test(value) ||
        (paint.test(n.prop) && !keyword && !/var\(--ui-/u.test(value))
      )
        report(n);
    }
  });
}

export function styleRules(profile: UiProfile): readonly (Rule & { readonly id: StyleRuleId })[] {
  return ids
    .filter((id) =>
      id === "contract-selectors-only"
        ? profile === "renderer"
        : id !== "placement-only" || profile !== "renderer",
    )
    .map((id) => ({
      id,
      extensions: [".css"],
      reasons: UI_LEDGER_REASONS,
      scan(file) {
        const hits: Hit[] = [];
        try {
          const root = parse(file.text, { from: undefined });
          check(root, id, (n) =>
            hits.push({
              line: n.source?.start?.line ?? 1,
              snippet: n.toString().split("\n")[0] ?? "",
            }),
          );
        } catch (error) {
          if (!(error instanceof Error) || error.name !== "CssSyntaxError") throw error;
          hits.push({
            line: "line" in error && typeof error.line === "number" ? error.line : 1,
            snippet: "Invalid CSS",
          });
        }
        return hits;
      },
    }));
}
export const stylelintPlugins: readonly Plugin[] = ids.map((id) => {
  const ruleName = "keel-ui/" + id;
  const messages = { rejected: ruleName };
  const run: RuleBase<boolean> = (enabled) => (root, result) => {
    if (enabled)
      check(root, id, (node) =>
        stylelint.utils.report({ ruleName, result, node, message: messages.rejected }),
      );
  };
  return stylelint.createPlugin(ruleName, Object.assign(run, { ruleName, messages }));
});
