import { resolveTheme } from "@keel-kit/theme";
import {
  createElement,
  type ReactElement,
  type ReactNode,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  type BundledLanguage,
  bundledLanguages,
  codeToTokens,
  type ThemeRegistration,
} from "shiki";
import { type Components, type CustomRendererProps, Streamdown } from "streamdown";
import { useUi } from "./provider.tsx";

function supports(language: string): language is BundledLanguage {
  return Object.hasOwn(bundledLanguages, language);
}
function Fence({ code, language }: CustomRendererProps): ReactElement {
  return createElement(Code, { text: code, language });
}
export function Code({ text: code, language }: { text: string; language: string }): ReactElement {
  const { theme, form, choice, prefs } = useUi();
  const mode = choice.choice.mode === "system" ? prefs.scheme : choice.choice.mode;
  const palette = useMemo<ThemeRegistration>(() => {
    const t = resolveTheme(theme, mode, form).tokens;
    return {
      name: theme.id + "-" + mode,
      type: mode,
      fg: t.color.fg,
      bg: t.color.bg,
      settings: [
        { scope: ["keyword", "storage"], settings: { foreground: t.color.accent } },
        { scope: "string", settings: { foreground: t.status.success.fg } },
        { scope: "constant", settings: { foreground: t.status.warning.fg } },
        { scope: "comment", settings: { foreground: t.status.neutral.fg, fontStyle: "italic" } },
      ],
    };
  }, [theme, form, mode]);
  const [paint, set] = useState<{ code: string; nodes: ReactNode }>();
  useEffect(() => {
    let live = true;
    void codeToTokens(code, { lang: supports(language) ? language : "text", theme: palette })
      .then(({ tokens }) => {
        if (live)
          set({
            code,
            nodes: tokens.map((line, i) =>
              createElement(
                "span",
                { key: i, className: "ui-code-line" },
                line.map(({ content, color, offset }) =>
                  createElement("span", { key: offset, style: { color } }, content),
                ),
                i === tokens.length - 1 ? "" : "\n",
              ),
            ),
          });
      })
      .catch(() => {
        if (live) set(undefined);
      });
    return () => {
      live = false;
    };
  }, [palette, code, language]);
  return createElement(
    "pre",
    { className: "ui-code", "data-background": theme.recipes.code.background },
    createElement("code", { "data-language": language }, paint?.code === code ? paint.nodes : code),
  );
}
const plugins = { renderers: [{ language: Object.keys(bundledLanguages), component: Fence }] };
const components: Components = {
  // A real link says where it leads and can be opened or copied from the message's menu. The library has dropped
  // unsafe addresses by now, and gives a link that is still arriving one of its own.
  a: ({ href, children }) =>
    href === undefined || href.startsWith("streamdown:")
      ? createElement("span", null, children)
      : createElement(
          "a",
          {
            className: "ui-markdown-link",
            href,
            target: "_blank",
            rel: "noopener noreferrer",
          },
          children,
        ),
  img: ({ src, alt }) => createElement("img", { className: "ui-image", src, alt }),
};
export type MarkdownProps = (
  | { children: string; text?: never }
  | { text: string; children?: never }
) & { streaming?: boolean };
export function Markdown(p: MarkdownProps): ReactElement {
  return createElement(Streamdown, {
    className: "ui-markdown",
    mode: p.streaming ? "streaming" : "static",
    plugins,
    components,
    controls: false,
    children: p.children ?? p.text,
  });
}
