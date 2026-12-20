import { type CopyNamespace, defineCopy, type Label } from "@keel-kit/copy";
import type { MenuItemProps } from "./props.ts";

const messages = {
  more: "More actions",
  cut: "Cut",
  copy: "Copy",
  paste: "Paste",
  selectAll: "Select all",
  native: "Browser menu on next right-click",
  armed: "Right-click here again for the browser menu. Escape cancels.",
  denied:
    "Clipboard unavailable. Use a keyboard shortcut or Shift + right-click for the browser menu.",
  changed: "The selection changed. Select the text again.",
} as const;

export const menuCopy: CopyNamespace<"menu", typeof messages> = defineCopy({
  id: "menu",
  baseLocale: "en",
  messages,
  translations: {
    de: {
      more: "Weitere Aktionen",
      cut: "Ausschneiden",
      copy: "Kopieren",
      paste: "Einfügen",
      selectAll: "Alles auswählen",
      native: "Browsermenü beim nächsten Rechtsklick",
      armed: "Für das Browsermenü hier erneut rechtsklicken. Escape bricht ab.",
      denied:
        "Zwischenablage nicht verfügbar. Verwende ein Tastenkürzel oder Umschalt + Rechtsklick für das Browsermenü.",
      changed: "Die Auswahl hat sich geändert. Wähle den Text erneut aus.",
    },
  },
});

export type MenuWord = keyof typeof messages;
export function menuShortcut(event: { key: string; shiftKey: boolean }): boolean {
  return event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");
}

export interface MenuPoint {
  readonly x: number;
  readonly y: number;
}

export interface MenuCommand<I extends string = string> extends MenuItemProps<I> {
  run(this: void): void;
}

/** Returning native leaves context gestures to the platform. More still offers these commands. */
export type MenuPolicy = (
  surface: string,
  commands: readonly MenuCommand[],
) => readonly MenuCommand[] | "native";

/** The editing owner captures its range, then checks the target before each effect. */
export interface TextMenuTarget {
  readonly selected: string;
  readonly readOnly: boolean;
  valid(): boolean;
  replace(text: string): void;
  selectAll(): void;
  focus(): void;
}

/** A renderer supplies the platform clipboard and reports failed access. */
export interface TextMenuEffects {
  label(key: MenuWord): Label;
  copy(text: string, cut?: () => void): void;
  paste(insert: (text: string) => void): void;
  changed(): void;
}

export function textMenuCommands(
  target: TextMenuTarget | null,
  effects: TextMenuEffects,
): readonly MenuCommand[] {
  function replace(text: string) {
    if (!target?.valid() || target.readOnly) effects.changed();
    else target.replace(text);
  }
  return [
    {
      id: "cut",
      label: effects.label("cut"),
      disabled: !target || target.readOnly || !target.selected,
      run() {
        if (target && !target.readOnly && target.selected && target.valid())
          effects.copy(target.selected, () => replace(""));
      },
    },
    {
      id: "copy",
      label: effects.label("copy"),
      disabled: !target?.selected,
      run() {
        if (target?.selected && target.valid()) effects.copy(target.selected);
      },
    },
    {
      id: "paste",
      label: effects.label("paste"),
      disabled: !target || target.readOnly,
      run() {
        if (target && !target.readOnly && target.valid())
          effects.paste((text) => {
            if (text) replace(text);
          });
      },
    },
    {
      id: "selectAll",
      label: effects.label("selectAll"),
      run() {
        if (target?.valid()) target.selectAll();
      },
    },
  ];
}
