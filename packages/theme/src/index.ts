import { InvariantError } from "@keel-kit/result/invariant";
import type { Theme, ThemeDocument } from "./document.ts";
import { parseTheme } from "./parse.ts";

export * from "./document.ts";
export { checkTheme, migrateTheme, parseTheme } from "./parse.ts";
export { type ResolvedTheme, resolveChartLines, resolveTheme } from "./resolve.ts";

export function defineTheme<const Id extends string>(doc: ThemeDocument<Id>): Theme<Id> {
  const parsed = parseTheme(doc, "strict");
  if (!parsed.ok) throw new InvariantError(parsed.error.message);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the id passes through the schema unchanged.
  return parsed.value.theme as Theme<Id>;
}

export interface ThemeSet<Id extends string> {
  readonly themes: readonly Theme<Id>[];
  get(id: string): Theme<Id> | undefined;
  add<const Next extends string>(theme: Theme<Next>): ThemeSet<Id | Next>;
}
export function themeSet<const T extends readonly Theme[]>(
  ...themes: T
): ThemeSet<T[number]["id"]> {
  const byId = new Map<string, Theme<T[number]["id"]>>();
  for (const theme of themes) {
    if (byId.has(theme.id)) throw new InvariantError("Duplicate theme " + theme.id);
    byId.set(theme.id, theme);
  }
  return {
    themes: Object.freeze(themes),
    get: (id) => byId.get(id),
    add: (theme) => themeSet(...themes, theme),
  };
}
