import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal as Xterm } from "@xterm/xterm";
// oxlint-disable-next-line import/no-unassigned-import -- xterm uses its own canvas and character grid
import "@xterm/xterm/css/xterm.css";
import type { Label } from "@keel-kit/copy";
import { resolveTheme } from "@keel-kit/theme";
import { createElement, type ReactElement, useLayoutEffect, useRef } from "react";
import { useUi } from "./provider.tsx";

export interface TerminalProps {
  label: Label;
  value: string;
  onData?(data: string): void;
  onResize?(columns: number, rows: number): void;
}
export function Terminal(p: TerminalProps): ReactElement {
  const { text, theme, choice, prefs, form } = useUi(),
    root = useRef<HTMLDivElement>(null),
    term = useRef<Xterm | null>(null),
    previous = useRef(""),
    current = useRef(p);
  current.current = p;
  const mode = choice.choice.mode === "system" ? prefs.scheme : choice.choice.mode;
  useLayoutEffect(() => {
    const parent = root.current;
    if (!parent) return undefined;
    const instance = new Xterm({ convertEol: true, screenReaderMode: true }),
      fit = new FitAddon();
    term.current = instance;
    instance.loadAddon(fit);
    instance.onData((data) => current.current.onData?.(data));
    instance.onResize(({ cols, rows }) => current.current.onResize?.(cols, rows));
    instance.open(parent);
    try {
      const gpu = new WebglAddon();
      gpu.onContextLoss(() => gpu.dispose());
      instance.loadAddon(gpu);
    } catch {
      /* Keep the DOM renderer on devices without WebGL. */
    }
    const observer = new ResizeObserver(() => {
      if (parent.clientWidth && parent.clientHeight) fit.fit();
    });
    observer.observe(parent);
    return () => {
      observer.disconnect();
      instance.dispose();
      term.current = null;
      previous.current = "";
    };
  }, []);
  useLayoutEffect(() => {
    const t = term.current;
    if (!t) return;
    const { color, font } = resolveTheme(theme, mode, form).tokens;
    t.options.theme = {
      background: color.bg,
      foreground: color.fg,
      cursor: color.accent,
      selectionBackground: color.selection,
    };
    t.options.fontFamily = [font.mono.family, ...font.mono.fallback].join(",");
    t.options.disableStdin = !p.onData;
    t.textarea?.setAttribute("aria-label", text(p.label));
  }, [theme, mode, form, p, text]);
  useLayoutEffect(() => {
    const t = term.current;
    if (!t) return;
    if (p.value.startsWith(previous.current)) t.write(p.value.slice(previous.current.length));
    else t.write("\x1bc" + p.value);
    previous.current = p.value;
  }, [p.value]);
  return createElement("div", { className: "ui-terminal", ref: root });
}
