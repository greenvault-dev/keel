// What a menu offers and in which order. A renderer adds the ready commands for text, links and images to an
// owner's items, orders them here and lets the app's one policy change the result.

import { type UiWord, uiWord } from "./copy.ts";
import { freezeAll } from "./frozen.ts";
import type { MenuItemProps } from "./props.ts";

export function menuShortcut(event: { key: string; shiftKey: boolean }): boolean {
  return event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");
}

/** A place in the viewport. With a height it is a line of text, which the menu leaves clear. */
export interface MenuPoint {
  readonly x: number;
  readonly y: number;
  readonly height?: number;
}

/** What a menu was opened on, handed to an item's run. */
export interface MenuHit {
  /** The selected text, "" without a selection. */
  readonly text: string;
  /** The address of the link. */
  readonly link?: string;
  /** The address of the image. */
  readonly image?: string;
}

/** A command that is ready to run: it already holds what the menu was opened on. */
export interface MenuCommand<I extends string = string> extends MenuItemProps<I> {
  run(this: void): void;
}

/**
 * The sections with a place of their own, in the order a menu shows them. An item without a section, or with one
 * of the app's own, stands at "rest".
 */
export const MENU_SECTIONS = [
  // Undo changes what is selected, and with that the entries below it. At the top it keeps its place for the next press.
  "history",
  "link",
  "image",
  "first",
  "clipboard",
  "rest",
  "browser",
] as const;
/** A known section, or a name of the app's own. */
export type MenuSection = (typeof MENU_SECTIONS)[number] | (string & Record<never, never>);

/** The surfaces a renderer's own text controls name. */
export const TEXT_SURFACES = ["field", "search", "composer", "editor"] as const;
export type TextSurface = (typeof TEXT_SURFACES)[number];
/**
 * What a menu belongs to, for the policy. S names the surfaces of the packages an app uses; any other name works.
 */
export type MenuSurface<S extends string = never> =
  | TextSurface
  | S
  | (string & Record<never, never>);

/**
 * The app's one say over every menu that names its surface: it returns the commands to show, in order. "native"
 * leaves context gestures to the platform; a menu's own button still offers its commands.
 */
export type MenuPolicy<S extends string = never> = (
  surface: MenuSurface<S>,
  commands: readonly MenuCommand[],
) => readonly MenuCommand[] | "native";

/** Puts items in the order of MENU_SECTIONS. Within a section they keep the order they came in. */
export function orderMenu<T extends Pick<MenuItemProps, "section">>(items: readonly T[]): T[] {
  const places: readonly string[] = MENU_SECTIONS,
    rest = places.indexOf("rest");
  const place = ({ section }: T) => {
    const at = section === undefined ? -1 : places.indexOf(section);
    return at < 0 ? rest : at;
  };
  return items.toSorted((a, b) => place(a) - place(b));
}

/** Splits a menu where the section changes. A line goes between two groups. */
export function menuGroups<T extends Pick<MenuItemProps, "section">>(items: readonly T[]): T[][] {
  const groups: T[][] = [];
  const name = (item?: T) => item?.section ?? "rest";
  for (const item of items) {
    const group = groups.at(-1);
    if (group && name(group[0]) === name(item)) group.push(item);
    else groups.push([item]);
  }
  return groups;
}

/** The editing owner captures its range, then checks the target before each effect. */
export interface TextMenuTarget {
  readonly selected: string;
  /** Text to read only: nothing that changes it is offered. */
  readonly readOnly: boolean;
  valid(): boolean;
  replace(text: string): void;
  /** Absent: the owner cannot select its whole text. */
  selectAll?(): void;
  focus(): void;
  /** Takes the last edit back. null: there is none. Absent: the owner keeps no history. */
  readonly undo?: ((this: void) => void) | null;
  /** Repeats the edit that was taken back, as undo. */
  readonly redo?: ((this: void) => void) | null;
}

/** What a renderer does for the ready commands. It reports failed access itself. */
export interface MenuEffects {
  /** `said` shows that it worked, for a command with nothing to see and no key that does the same. */
  copy(text: string, cut?: () => void, said?: boolean): void;
  paste(insert: (text: string) => void): void;
  changed(): void;
  /** Opens an address beside the app. */
  open(url: string): void;
  save(url: string): void;
}

function command(
  id: UiWord,
  section: MenuSection,
  run: (this: void) => void,
  more: Partial<Pick<MenuItemProps, "icon" | "shortcut" | "disabled">> = {},
): MenuCommand {
  return { id, label: uiWord(id), section, run, ...more };
}

/** Clipboard and history commands for captured text. */
export function textMenuCommands(
  target: TextMenuTarget | null,
  effects: Pick<MenuEffects, "copy" | "paste" | "changed">,
): readonly MenuCommand[] {
  if (!target) return [];
  const { selected, readOnly } = target;
  function replace(text: string) {
    if (target?.valid()) target.replace(text);
    else effects.changed();
  }
  const cut = command(
    "cut",
    "clipboard",
    () => {
      if (target.valid()) effects.copy(selected, () => replace(""));
    },
    { icon: "cut", shortcut: "Mod+X", disabled: !selected },
  );
  const copy = command(
    "copy",
    "clipboard",
    () => {
      if (target.valid()) effects.copy(selected);
    },
    { icon: "copy", shortcut: "Mod+C", disabled: !selected },
  );
  const paste = command(
    "paste",
    "clipboard",
    () => {
      if (target.valid())
        effects.paste((text) => {
          if (text) replace(text);
        });
    },
    { icon: "paste", shortcut: "Mod+V" },
  );
  const history = (["undo", "redo"] as const).flatMap((id) => {
    const step = target[id];
    if (step === undefined) return [];
    const shortcut = id === "undo" ? "Mod+Z" : "Mod+Shift+Z";
    return command(
      id,
      "history",
      () => {
        if (target.valid()) step?.();
      },
      { icon: id, shortcut, disabled: !step },
    );
  });
  return [
    ...(readOnly ? [copy] : [cut, copy, paste]),
    ...(target.selectAll !== undefined
      ? [
          command(
            "selectAll",
            "clipboard",
            () => {
              if (target.valid()) target.selectAll?.();
            },
            { shortcut: "Mod+A" },
          ),
        ]
      : []),
    ...(readOnly ? [] : history),
  ];
}

/** A page of its own can show only what a server sends. */
const served = (url: string) => /^https?:/i.test(url);

/** Commands for a link. */
export function linkMenuCommands(
  url: string,
  effects: Pick<MenuEffects, "copy" | "open">,
): readonly MenuCommand[] {
  return [
    ...(served(url)
      ? [command("openLink", "link", () => effects.open(url), { icon: "external" })]
      : []),
    command("copyLink", "link", () => effects.copy(url, undefined, true), { icon: "link" }),
  ];
}

/** Commands for an image. */
export function imageMenuCommands(
  url: string,
  effects: Pick<MenuEffects, "open" | "save">,
): readonly MenuCommand[] {
  return [
    ...(served(url)
      ? [command("openImage", "image", () => effects.open(url), { icon: "external" })]
      : []),
    command("saveImage", "image", () => effects.save(url), { icon: "download" }),
  ];
}

freezeAll(MENU_SECTIONS, TEXT_SURFACES);
