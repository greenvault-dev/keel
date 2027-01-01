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

export const NATIVE_THEME_VERSION = 1;
/** One theme as a file that the Swift and Compose libraries read. Raise the version when a reader would break. */
export interface NativeThemeFile {
  readonly version: typeof NATIVE_THEME_VERSION;
  readonly id: string;
  readonly light: NativeTokens;
  readonly dark: NativeTokens;
}
export function nativeThemeFile(t: Theme, form: Form): NativeThemeFile {
  return {
    version: NATIVE_THEME_VERSION,
    id: t.id,
    light: projectNative(t, "light", form).tokens,
    dark: projectNative(t, "dark", form).tokens,
  };
}
