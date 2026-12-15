import { resolveTheme } from "@keel-kit/theme";
import type { Mode } from "@keel-kit/tokens";
import { createElement, type ReactElement, useMemo } from "react";
import {
  type BundledLanguage,
  bundledLanguages,
  codeToTokens,
  type ThemeRegistration,
} from "shiki";
import { type CodeHighlighterPlugin, type HighlightResult, Streamdown } from "streamdown";
import { useUi } from "./provider.tsx";

function supports(language: string): language is BundledLanguage {
  return Object.hasOwn(bundledLanguages, language);
}
export interface MarkdownProps {
  children: string;
  streaming?: boolean;
}
export function Markdown(p: MarkdownProps): ReactElement {
  const { theme, form, choice, prefs } = useUi();
  const mode = choice.choice.mode === "system" ? prefs.scheme : choice.choice.mode;
  const code = useMemo<CodeHighlighterPlugin>(() => {
    function shiki(m: Mode): ThemeRegistration {
      const t = resolveTheme(theme, m, form).tokens;
      return {
        name: theme.id + "-" + m,
        type: m,
        fg: t.color.fg,
        bg: t.color.bg,
        settings: [
          { scope: ["keyword", "storage"], settings: { foreground: t.color.accent } },
          { scope: "string", settings: { foreground: t.status.success.fg } },
          { scope: "constant", settings: { foreground: t.status.warning.fg } },
          { scope: "comment", settings: { foreground: t.status.neutral.fg, fontStyle: "italic" } },
        ],
      };
    }
    const light = shiki("light"),
      dark = shiki("dark"),
      cache = new Map<string, HighlightResult>();
    return {
      name: "shiki",
      type: "code-highlighter",
      getSupportedLanguages: () => Object.keys(bundledLanguages),
      supportsLanguage: supports,
      getThemes: () => [light, dark],
      highlight(o, cb) {
        const key = JSON.stringify([o.language, o.code]),
          hit = cache.get(key);
        if (hit) return hit;
        void codeToTokens(o.code, {
          lang: supports(o.language) ? o.language : "text",
          theme: mode === "light" ? light : dark,
        })
          .then((result) => {
            const value = {
              tokens: result.tokens.map((line) =>
                line.map(({ content, offset, color }) => ({
                  content,
                  offset,
                  ...(color ? { color } : {}),
                })),
              ),
            };
            if (!o.isIncomplete) {
              if (cache.size >= 64) cache.clear();
              cache.set(key, value);
            }
            cb?.(value);
          })
          .catch(() => cb?.({ tokens: [[{ content: o.code }]] }));
        return null;
      },
    };
  }, [theme, form, mode]);
  return createElement(Streamdown, {
    className: "ui-markdown",
    mode: p.streaming ? "streaming" : "static",
    plugins: { code },
    shikiTheme: code.getThemes(),
    children: p.children,
  });
}
