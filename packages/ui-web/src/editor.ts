import { EditorView } from "@codemirror/view";
import type { Label } from "@keel-kit/copy";
import { basicSetup } from "codemirror";
import { createElement, type ReactElement, useLayoutEffect, useRef } from "react";
import { useUi } from "./provider.tsx";
export interface EditorProps {
  label: Label;
  value: string;
  readOnly?: boolean;
  onChange?(value: string): void;
}
export function Editor(p: EditorProps): ReactElement {
  const { text } = useUi(),
    label = text(p.label),
    root = useRef<HTMLDivElement>(null),
    view = useRef<EditorView | null>(null),
    current = useRef(p);
  current.current = p;
  useLayoutEffect(() => {
    if (!root.current) return undefined;
    const editor = new EditorView({
      doc: current.current.value,
      parent: root.current,
      extensions: [
        basicSetup,
        EditorView.editable.of(!p.readOnly),
        EditorView.contentAttributes.of({
          "aria-label": label,
          "aria-readonly": String(!!p.readOnly),
        }),
        EditorView.theme({
          "&": { color: "var(--ui-color-fg)", backgroundColor: "var(--ui-color-bg-raised)" },
          ".cm-activeLine,.cm-activeLineGutter": { backgroundColor: "var(--ui-color-accent-soft)" },
          ".cm-content": { fontFamily: "var(--ui-font-mono)" },
          ".cm-gutters": {
            color: "var(--ui-color-fg-muted)",
            backgroundColor: "var(--ui-color-bg-inset)",
          },
        }),
        EditorView.updateListener.of((u) => {
          if (u.docChanged && !current.current.readOnly) {
            const value = u.state.doc.toString();
            if (current.current.value !== value) current.current.onChange?.(value);
          }
        }),
      ],
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
  }, [label, p.readOnly]);
  useLayoutEffect(() => {
    const e = view.current;
    if (e && e.state.doc.toString() !== p.value)
      e.dispatch({ changes: { from: 0, to: e.state.doc.length, insert: p.value } });
  }, [p.value]);
  return createElement("div", { ref: root, className: "ui-editor" });
}
