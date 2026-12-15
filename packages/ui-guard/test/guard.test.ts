import { scanSources } from "@keel-kit/guards";
import { expectCaught } from "@keel-kit/guards/testing";
import { PRIMITIVE_IDS } from "@keel-kit/ui-contracts";
import stylelint from "stylelint";
import { expect, it } from "vitest";
import { eslintPlugin, uiPlants, uiRules } from "../src/index.ts";
import { stylelintPlugins, stylePlants, styleRules } from "../src/stylelint.ts";

const app = {
  renderer: "ui-web",
  contentScopes: ["content/**"],
  registryModule: "registry.ts",
  registrySource: { path: "registry.ts", text: "interface CustomProps { heading?: Label }" },
} as const;
const rules = uiRules("app", app);
function scan(text: string, path = "page.tsx") {
  return scanSources({ files: new Map([[path, text]]), rules });
}
it("holds each rule and its plugin to the same plant and a clean source", () => {
  const text =
    "<><Button label={labels.save} /><Row title={{ data: item.name }} /><Swatch color={item.color} /></>";
  expect(scan(text).violations).toEqual([]);
  expect(rules).toHaveLength(Object.keys(uiPlants).length);
  for (const rule of rules) {
    const id = rule.id;
    const plant = uiPlants[id];
    expectCaught(rule, plant);
    expect(rule.scan({ text, path: plant.path }), id).toEqual([]);
    const messages: string[] = [];
    eslintPlugin.rules[id]
      .create({
        filename: plant.path,
        sourceCode: plant,
        options: [app],
        report: (p) => messages.push(p.message),
      })
      .Program();
    expect(messages, id).toContain(id);
  }
});

it("allows matching a stored choice while still catching a branch on a named theme", () => {
  expect(scan('const mode=saved?.theme===theme?saved.mode:"system"').findings).toEqual([]);
  expect(scan("themeChoiceSchema.refine(c=>c.theme===theme.id)").findings).toEqual([]);
  expect(scan('if (saved?.theme==="paper") draw()').findings.map((f) => f.rule)).toContain(
    "no-theme-branch",
  );
});
it("checks copy on labels and exempts content and the state registry", () => {
  for (const snippet of [
    '<Row title={{data:"Inbox"}}/>',
    "<Text text={`Count ${n}`}/>",
    '<Button>{"Save"}</Button>',
    '<Row title="Inbox"/>',
    '<Custom heading="Inbox"/>',
    'const fields={title:{data:"Inbox"}}',
  ]) {
    expect(
      scan(snippet).findings.map((f) => f.rule),
      snippet,
    ).toContain("no-literal-copy");
  }
  expect(scan("<button>Save</button>", "content/page.tsx").findings).toEqual([]);
  expect(scan(uiPlants["state-words-from-registry"].text, "registry.ts").findings).toEqual([]);
  expect(scan("<Row").transient).toBe(true);
  expect(uiRules("renderer", app).some((r) => r.id === "no-literal-copy")).toBe(false);
  expect(uiRules("app-placement", app).find((r) => r.id === "no-literal-copy")?.reasons).toContain(
    "migration",
  );
});
it("checks renderer selectors for every primitive", () => {
  const css = styleRules("renderer");
  const text =
    "@layer ui.base { " +
    PRIMITIVE_IDS.map((id) => ".ui-" + id + " { color: var(--ui-color-fg) }").join("\n") +
    " }";
  for (const rule of css) expect(rule.scan({ path: "view.css", text }), rule.id).toEqual([]);
  expect(
    css
      .find((r) => r.id === "contract-selectors-only")
      ?.scan({ path: "view.css", text: ".ui-button[data-shape=unknown] {}" }),
  ).toHaveLength(1);
});
it("runs the same CSS plants through guards and Stylelint", async () => {
  const all = new Map(
    [...styleRules("renderer"), ...styleRules("app-placement")].map((rule) => [rule.id, rule]),
  );
  expect(all.size).toBe(Object.keys(stylePlants).length);
  for (const [id, rule] of all) {
    const plant = stylePlants[id];
    expectCaught(rule, plant);
    expect(
      rule.scan({ path: plant.path, text: "@layer ui.base { .ui-row { display: flex } }" }),
    ).toEqual([]);
    const name = "keel-ui/" + id;
    const linted = await stylelint.lint({
      code: plant.text,
      config: { plugins: [...stylelintPlugins], rules: { [name]: true } },
    });
    expect(
      linted.results[0]?.warnings.map((w) => w.rule),
      id,
    ).toContain(name);
  }
});
