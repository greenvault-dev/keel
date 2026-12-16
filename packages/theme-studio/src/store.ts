import type { Label } from "@keel-kit/copy";
import { ok, type Result } from "@keel-kit/result";
import { parseTheme, type ThemeDocument, type ThemeFailure } from "@keel-kit/theme";
import { paper } from "@keel-kit/theme/fixtures";
import type { TokenSeeds } from "@keel-kit/tokens";
import { RECIPE_PRESETS } from "@keel-kit/ui-contracts";
import type { ReactNode } from "react";
export interface ThemeRecord {
  readonly doc: ThemeDocument;
  readonly savedAt: number;
  readonly by?: string;
}
export interface ThemeStore {
  list(): Promise<readonly { id: string; label: string; owner?: string }[]>;
  load(id: string): Promise<ThemeRecord | null>;
  save(doc: ThemeDocument, note?: string): Promise<Result<ThemeRecord, ThemeFailure>>;
  history?(id: string): Promise<readonly ThemeRecord[]>;
}
export interface PreviewFrame {
  readonly id: string;
  readonly label: Label;
  render(): ReactNode;
}
export interface PickAggregator {
  readonly people: readonly string[];
  consensus(docs: readonly ThemeDocument[]): ThemeDocument;
}
export function scaffoldTheme(
  id: string,
  preset: keyof typeof RECIPE_PRESETS,
  seeds?: Partial<TokenSeeds>,
): ThemeDocument {
  return {
    ...paper,
    id,
    label: id,
    recipes: RECIPE_PRESETS[preset],
    tokens: { ...paper.tokens, ...seeds },
  };
}
export function record(
  doc: ThemeDocument,
  note: string | undefined,
  savedAt: number,
): Result<ThemeRecord, ThemeFailure> {
  const parsed = parseTheme(note === undefined ? doc : { ...doc, note }, "strict");
  return parsed.ok ? ok({ doc: parsed.value.theme, savedAt }) : parsed;
}
