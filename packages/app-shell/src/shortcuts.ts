import type { Cancel } from "@keel-kit/base";
import { type MessageRef, msg } from "@keel-kit/copy";
import { invariant } from "@keel-kit/result";
import type { PrimitiveComponents, UiRegistry } from "@keel-kit/ui-contracts";
import { createElement as h, type ReactNode, useEffect } from "react";
import { shellCopy } from "./index.ts";
export interface Shortcut {
  id: string;
  keys: readonly string[];
  label: MessageRef;
  when(): boolean;
  run(): void;
}
export function defineShortcuts<const S extends readonly Shortcut[]>(shortcuts: S): S {
  const ids = new Set<string>();
  for (const s of shortcuts) {
    invariant(
      s.id && !ids.has(s.id) && s.keys.length && s.keys.every((k) => k.trim()),
      "Invalid shortcut",
    );
    ids.add(s.id);
    invariant(
      !shortcuts.some(
        (other) =>
          other !== s &&
          other.keys.length >= s.keys.length &&
          s.keys.every((k, i) => k === other.keys[i]),
      ),
      "Ambiguous shortcut",
    );
  }
  return shortcuts;
}
export function chordStep(
  prefix: readonly string[],
  key: string,
  shortcuts: readonly Shortcut[],
): { prefix: readonly string[]; match?: Shortcut } {
  const next = [...prefix, key],
    candidates = shortcuts.filter((s) => s.when() && next.every((k, i) => s.keys[i] === k));
  const match = candidates.find((s) => s.keys.length === next.length);
  if (match) return { prefix: [], match };
  if (candidates.length) return { prefix: next };
  return prefix.length ? chordStep([], key, shortcuts) : { prefix: [] };
}
export function useShortcuts(
  shortcuts: readonly Shortcut[],
  subscribe: (cb: (key: string) => boolean) => Cancel,
): void {
  useEffect(() => {
    let prefix: readonly string[] = [];
    return subscribe((key) => {
      const step = chordStep(prefix, key, shortcuts);
      prefix = step.prefix;
      step.match?.run();
      return !!step.match || prefix.length > 0;
    });
  }, [shortcuts, subscribe]);
}
export function ShortcutSheet<R extends UiRegistry>({
  ui,
  shortcuts,
  open,
  onDismiss,
}: {
  ui: PrimitiveComponents<R, ReactNode>;
  shortcuts: readonly Shortcut[];
  open: boolean;
  onDismiss(this: void): void;
}): ReactNode {
  return h(ui.Sheet, {
    kind: "modal",
    title: msg(shellCopy, "shortcuts"),
    initialFocus: "first",
    open,
    onDismiss,
    children: shortcuts
      .filter((s) => s.when())
      .map((s) =>
        h(ui.Button, {
          key: s.id,
          label: s.label,
          onPress() {
            onDismiss();
            s.run();
          },
        }),
      ),
  });
}
