import { type Mode, type NativeTokens, toNativeTokens } from "@keel-kit/tokens";
import type { Form } from "@keel-kit/ui-contracts";
import { type ResolvedTheme, resolveTheme, type Theme } from "./index.ts";
export interface NativeTheme extends Omit<ResolvedTheme, "tokens"> {
  readonly tokens: NativeTokens;
}
export function projectNative(t: Theme, mode: Mode, form: Form): NativeTheme {
  const resolved = resolveTheme(t, mode, form);
  return { ...resolved, tokens: toNativeTokens(resolved.tokens) };
}
