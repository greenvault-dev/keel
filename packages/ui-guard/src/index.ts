import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, matchesGlob, relative } from "node:path";
import {
  type Hit,
  lineOfNode,
  parseSource,
  type Rule,
  SCRIPT_EXTENSION_LIST,
  type SourceFile,
  walk,
} from "@keel-kit/guards";
import { catalogue } from "@keel-kit/ui-contracts/catalogue";

export type UiProfile = "app" | "app-placement" | "renderer";
export const UI_LEDGER_REASONS = ["migration", "content-scope"] as const;
export interface UiGuardOptions {
  readonly renderer: "ui-web" | "ui-native";
  readonly contentScopes?: readonly string[];
  readonly allowImports?: readonly string[];
  /** Repo-relative path or glob of the project's state and label registry. */
  readonly registryModule?: string;
  /** Supply the registry text for an in-memory scan. */
  readonly registrySource?: SourceFile;
}

const examples = {
  "no-intrinsic-elements": "<button />",
  "no-style-props": "<Row style={styles.row} />",
  "no-look-literals": 'const ink = "#123456"',
  "no-foreign-ui-imports": 'import Button from "@mui/material/Button"',
  "no-deep-imports": 'import Row from "@keel-kit/ui-web/src/row"',
  "no-theme-branch": 'if (theme.id === "paper") render()',
  "no-css-imports": 'import "./skin.css"',
  "no-literal-live-roles": '<Row role="alert" />',
  "state-words-from-registry": 'const state = {word: labels.ready, code: "RDY", tone:"success"}',
  "no-literal-copy": "<Button>Save</Button>",
};
export type UiRuleId = keyof typeof examples;
function entries<T>(make: (id: UiRuleId) => T): Record<UiRuleId, T> {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- all keys of examples are assigned in the loop.
  const out = {} as Record<UiRuleId, T>;
  for (const id of Object.keys(examples)) if (isRuleId(id)) out[id] = make(id);
  return out;
}
function isRuleId(id: string): id is UiRuleId {
  return Object.hasOwn(examples, id);
}
export const uiPlants: Readonly<Record<UiRuleId, SourceFile>> = entries((id) => ({
  path: "fixture/view.tsx",
  text: examples[id],
}));

type Node = Parameters<typeof lineOfNode>[0];
const commonLabels = new Set([
  "title",
  "label",
  "placeholder",
  "aria-label",
  "alt",
  "inverseLabel",
]);
const primitives = catalogue().primitives;
const colorProps = new Set(
  primitives.filter((p) => p.props.some((prop) => prop.name === "color")).map((p) => p.component),
);
const labels = new Map(
  primitives.map((p) => [
    p.component,
    new Set(
      [...p.props, ...p.members.flatMap((m) => m.props)]
        .filter((prop) => prop.type === "Label")
        .map((prop) => prop.name),
    ),
  ]),
);
const styleProps = new Set([
  "style",
  "styles",
  "class",
  "className",
  "css",
  "sx",
  "color",
  "backgroundColor",
  "fontSize",
  "fontFamily",
  "borderRadius",
  "boxShadow",
  "shadowColor",
  "textStyle",
  "contentContainerStyle",
]);
const liveRoles = new Set(["alert", "status", "log", "timer", "marquee"]);
const foreign =
  /^(?:@(?:mui|radix-ui|chakra-ui|mantine|headlessui|react-native|fluentui|emotion|tamagui)\/|(?:antd|react-native|react-native-web|react-bootstrap|styled-components|tamagui|lucide-react|react-icons|react-aria-components)(?:\/|$))/u;
const look =
  /(?:^|[\s(,:])(?:#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})\b|(?:rgba?|hsla?|oklch|color-mix|linear-gradient)\(|-?\d+(?:\.\d+)?(?:px|rem|em|pt|ms)\b)/iu;
function name(n: Node): string {
  switch (n.type) {
    case "Identifier":
    case "JSXIdentifier":
      return n.name;
    case "StringLiteral":
      return n.value;
    case "MemberExpression":
    case "OptionalMemberExpression":
    case "JSXMemberExpression":
      return name(n.object) + "." + name(n.property);
    default:
      return "";
  }
}
function literal(n: Node | null | undefined): string | undefined {
  if (!n) return undefined;
  switch (n.type) {
    case "StringLiteral":
      return n.value;
    case "TemplateLiteral":
      return n.quasis.map((q) => q.value.raw).join("${}");
    case "TSAsExpression":
    case "TSSatisfiesExpression":
    case "JSXExpressionContainer":
    case "TSNonNullExpression":
      return literal(n.expression);
    case "ConditionalExpression":
      return literal(n.consequent) ?? literal(n.alternate);
    case "LogicalExpression":
      return literal(n.right) ?? literal(n.left);
    case "ObjectExpression":
      for (const prop of n.properties)
        if (prop.type === "ObjectProperty" && name(prop.key) === "data") return literal(prop.value);
  }
  return undefined;
}
function theme(n: Node): boolean {
  return /(?:^|\.)(?:theme|themeId|skin|skinId|languageId|data-theme)(?:\.(?:id|name))?$/iu.test(
    name(n),
  );
}
function enabled(profile: UiProfile, id: UiRuleId): boolean {
  if (profile !== "renderer") return !(profile === "app-placement" && id === "no-css-imports");
  return [
    "no-look-literals",
    "no-theme-branch",
    "no-deep-imports",
    "state-words-from-registry",
  ].includes(id);
}
/** Collect Label declarations from a registry without importing or executing it. */
function registryLabels(o: UiGuardOptions): ReadonlySet<string> {
  const path = o.registryModule;
  const file =
    o.registrySource ??
    (path && /\.[cm]?[jt]sx?$/u.test(path) && !/[?*]/u.test(path) && existsSync(path)
      ? { path, text: readFileSync(path, "utf8") }
      : undefined);
  const keys = new Set<string>();
  if (!file) return keys;
  const parsed = parseSource(file);
  if (!parsed.ok) throw new Error(parsed.error.message);
  walk(parsed.value, (n) => {
    if (n.type !== "TSPropertySignature") return;
    const type = n.typeAnnotation?.typeAnnotation;
    if (
      type?.type === "TSTypeReference" &&
      type.typeName.type === "Identifier" &&
      type.typeName.name === "Label"
    )
      keys.add(name(n.key));
  });
  return keys;
}
function examine(
  file: SourceFile,
  o: UiGuardOptions,
  customLabels: ReadonlySet<string>,
): Record<UiRuleId, Hit[]> | undefined {
  const hits = entries<Hit[]>(() => []);
  if (o.contentScopes?.some((g) => matchesGlob(file.path, g))) return hits;
  const result = parseSource(file);
  if (!result.ok) return undefined;
  const registry =
    file.path === o.registrySource?.path ||
    (o.registryModule !== undefined && matchesGlob(file.path, o.registryModule));
  const lines = file.text.split("\n");
  function hit(id: UiRuleId, n: Node): void {
    const line = lineOfNode(n);
    hits[id].push({ line, snippet: lines[line - 1]?.trim() ?? "" });
  }
  function imported(source: Node): void {
    const path = literal(source);
    if (!path) return;
    if (path === "@keel-kit/" + o.renderer + "/styles.css") return;
    if (/\.(?:css|scss|sass|less|styl)(?:[?#]|$)/iu.test(path)) hit("no-css-imports", source);
    const subpath = /^@keel-kit\/ui-(?:web|native)\/(.+)$/u.exec(path)?.[1];
    if (
      (subpath &&
        ![
          "markdown",
          "terminal",
          "editor",
          "code",
          "catalog",
          "vite",
          "testing/harness",
          "styles.css",
          "package.json",
        ].includes(subpath)) ||
      /(?:^@keel-kit\/[^/]+\/(?:src|dist|internal|private|components|primitives)(?:\/|$)|(?:^|\/)ui-(?:web|native)\/(?:src|dist|internal)\/)/u.test(
        path,
      )
    )
      hit("no-deep-imports", source);
    if (o.allowImports?.some((allowed) => path === allowed || path.startsWith(allowed + "/")))
      return;
    if (
      foreign.test(path) ||
      (/^@keel-kit\/ui-(?:web|native)(?:\/|$)/u.test(path) && path.split("/")[1] !== o.renderer)
    )
      hit("no-foreign-ui-imports", source);
  }
  function prop(key: string, value: Node | null | undefined, n: Node, component: string): void {
    if (styleProps.has(key) && !(key === "color" && colorProps.has(component)))
      hit("no-style-props", n);
    const text = literal(value);
    if (text === undefined) return;
    if (key === "aria-live" || (key === "role" && liveRoles.has(text)))
      hit("no-literal-live-roles", n);
    if (commonLabels.has(key) || labels.get(component)?.has(key) || customLabels.has(key))
      hit("no-literal-copy", n);
    if (!registry && ["stateWord", "stateCode", "statusWord", "statusCode"].includes(key))
      hit("state-words-from-registry", n);
  }
  walk(result.value, (n) => {
    switch (n.type) {
      case "JSXOpeningElement": {
        const component = name(n.name).split(".").at(-1) ?? "";
        if (
          n.name.type === "JSXNamespacedName" ||
          (n.name.type === "JSXIdentifier" && /^[a-z]/u.test(component))
        )
          hit("no-intrinsic-elements", n);
        for (const a of n.attributes) {
          if (a.type === "JSXAttribute") prop(name(a.name), a.value, a, component);
          else if (a.argument.type === "ObjectExpression")
            for (const p of a.argument.properties)
              if (p.type === "ObjectProperty") prop(name(p.key), p.value, p, component);
        }
        break;
      }
      case "JSXText":
        if (n.value.trim()) hit("no-literal-copy", n);
        break;
      case "JSXElement":
      case "JSXFragment":
        for (const child of n.children)
          if (child.type === "JSXExpressionContainer" && literal(child)?.trim())
            hit("no-literal-copy", child);
        break;
      case "ObjectExpression": {
        for (const p of n.properties)
          if (
            p.type === "ObjectProperty" &&
            (commonLabels.has(name(p.key)) || customLabels.has(name(p.key))) &&
            p.value.type === "ObjectExpression" &&
            literal(p.value) !== undefined
          )
            hit("no-literal-copy", p);
        const fields = new Set(
          n.properties.flatMap((p) => (p.type === "ObjectProperty" ? [name(p.key)] : [])),
        );
        if (!registry && fields.has("word") && (fields.has("code") || fields.has("tone")))
          hit("state-words-from-registry", n);
        break;
      }
      case "ImportDeclaration":
      case "ExportNamedDeclaration":
      case "ExportAllDeclaration":
        if (n.source) imported(n.source);
        break;
      case "ImportExpression":
        imported(n.source);
        break;
      case "CallExpression": {
        const first = n.arguments[0];
        if (!first) break;
        const callee = name(n.callee);
        if (n.callee.type === "Import" || callee === "require") imported(first);
        if (/(?:^|\.)(?:createElement|jsx|jsxs)$/u.test(callee) && literal(first) !== undefined)
          hit("no-intrinsic-elements", n);
        break;
      }
      case "LogicalExpression":
        if (theme(n.left)) hit("no-theme-branch", n);
        break;
      case "BinaryExpression":
        // A persisted ThemeChoice can be checked against the active theme without selecting a design by name.
        if (
          (n.operator === "===" || n.operator === "!==") &&
          theme(n.left) &&
          theme(n.right) &&
          literal(n.left) === undefined &&
          literal(n.right) === undefined &&
          (name(n.left).endsWith(".theme") || name(n.right).endsWith(".theme"))
        )
          break;
        if (theme(n.left) || theme(n.right)) hit("no-theme-branch", n);
        break;
      case "ConditionalExpression":
      case "IfStatement":
        if (theme(n.test)) hit("no-theme-branch", n);
        break;
      case "SwitchStatement":
        if (theme(n.discriminant)) hit("no-theme-branch", n);
        break;
      case "MemberExpression":
        if (n.computed && theme(n.property)) hit("no-theme-branch", n);
        break;
      case "TemplateElement":
      case "StringLiteral":
        if (look.test(n.type === "StringLiteral" ? n.value : n.value.raw))
          hit("no-look-literals", n);
        break;
    }
  });
  return hits;
}

type UiRule = Rule & { readonly id: UiRuleId };
export function uiRules(profile: UiProfile, o: UiGuardOptions): readonly UiRule[] {
  const customLabels = registryLabels(o);
  // Guards supplies one fresh SourceFile per rule. Keep only the last successful analysis.
  let previous: { file: SourceFile; hits: Record<UiRuleId, Hit[]> } | undefined;
  return Object.values(
    entries<UiRule>((id) => ({
      id,
      extensions: SCRIPT_EXTENSION_LIST,
      reasons: UI_LEDGER_REASONS,
      scan(file) {
        if (previous && previous.file.path === file.path && previous.file.text === file.text)
          return previous.hits[id];
        const hits = examine(file, o, customLabels);
        if (!hits) return [];
        previous = { file, hits };
        return hits[id];
      },
    })),
  ).filter((rule) => enabled(profile, rule.id));
}

interface LintContext {
  filename: string;
  cwd?: string;
  sourceCode: { text: string };
  options: readonly UiGuardOptions[];
  report(problem: { loc: { line: number; column: number }; message: string }): void;
}
interface PluginRule {
  meta: { type: "problem"; schema: readonly object[] };
  create(context: LintContext): { Program(): void };
}
interface Plugin {
  meta: { name: string };
  rules: Readonly<Record<UiRuleId, PluginRule>>;
  configs: { app(o: UiGuardOptions): FlatConfig; renderer: FlatConfig };
}
interface FlatConfig {
  plugins: Record<string, Plugin>;
  rules: Record<string, ["error", UiGuardOptions]>;
}
function config(profile: UiProfile, o: UiGuardOptions): FlatConfig {
  const rules: FlatConfig["rules"] = {};
  for (const rule of uiRules(profile, o)) rules["keel-ui/" + rule.id] = ["error", o];
  return { plugins: { "keel-ui": eslintPlugin }, rules };
}
// Rule contexts in a lint pass share the source object. Discard its analysis when the host releases it.
const analyses = new WeakMap<LintContext["sourceCode"], Map<string, Record<UiRuleId, Hit[]>>>();
function pluginHits(ctx: LintContext): Record<UiRuleId, Hit[]> | undefined {
  const source = ctx.sourceCode;
  const options = ctx.options[0] ?? { renderer: "ui-web" };
  const path = isAbsolute(ctx.filename)
    ? relative(ctx.cwd ?? process.cwd(), ctx.filename).replaceAll("\\", "/")
    : ctx.filename;
  const key = JSON.stringify([path, options]);
  const cache = analyses.get(source) ?? new Map<string, Record<UiRuleId, Hit[]>>();
  const cached = cache.get(key);
  if (cached) return cached;
  const hits = examine({ path, text: source.text }, options, registryLabels(options));
  if (hits) {
    cache.set(key, hits);
    analyses.set(source, cache);
  }
  return hits;
}

export const eslintPlugin: Plugin = {
  meta: { name: "keel-ui" },
  rules: entries((id) => ({
    meta: { type: "problem", schema: [{ type: "object" }] },
    create(ctx) {
      return {
        Program() {
          const hits = pluginHits(ctx);
          if (!hits) {
            ctx.report({ loc: { line: 1, column: 0 }, message: "Cannot parse UI source" });
            return;
          }
          for (const h of hits[id]) ctx.report({ loc: { line: h.line, column: 0 }, message: id });
        },
      };
    },
  })),
  configs: {
    app: (o) => config("app", o),
    get renderer() {
      return config("renderer", { renderer: "ui-web" });
    },
  },
};
// oxlint-disable-next-line import/no-default-export -- oxlint loads only the default plugin export.
export default eslintPlugin;
