import type { Label } from "@keel-kit/copy";
import { uiWord } from "@keel-kit/ui-contracts";

/** Writes keys such as "Mod+Shift+Z" the way the person's keyboard names them, and for assistive technology. */
export function shortcutText(
  keys: string,
  text: (label: Label) => string,
): { shown: string; aria?: string } {
  const mac = /Mac|iP/.test(navigator.platform),
    parts = keys.split("+"),
    key = parts.pop() ?? "",
    pointer = key === "RightClick";
  const last = pointer ? text(uiWord("rightClick")) : key;
  const has = (name: string) => parts.includes(name);
  const shown = mac
    ? [has("Ctrl") && "⌃", has("Alt") && "⌥", has("Shift") && "⇧", has("Mod") && "⌘"]
        .filter((sign) => sign !== false)
        .join("") +
      (pointer ? " " : "") +
      last
    : [
        (has("Mod") || has("Ctrl")) && text(uiWord("ctrl")),
        has("Alt") && text(uiWord("alt")),
        has("Shift") && text(uiWord("shift")),
        last,
      ]
        .filter((name) => name !== false)
        .join("+");
  if (pointer) return { shown };
  const names: Record<string, string> = { Mod: mac ? "Meta" : "Control", Ctrl: "Control" };
  return { shown, aria: [...parts.map((part) => names[part] ?? part), key].join("+") };
}
