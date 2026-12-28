// The closed id sets and axes every renderer, theme and guard reads. Ids are persisted: never rename or
// reuse one; a removal is a major release with a migration.

import { freezeAll } from "./frozen.ts";

/** Every primitive. Persisted (theme recipes, renderer attributes): never rename or reuse an id. */
export const PRIMITIVE_IDS = [
  "text",
  "icon",
  "stack",
  "inline",
  "grid",
  "inset",
  "page",
  "divider",
  "press",
  "button",
  "link",
  "field",
  "form",
  "switch",
  "checkbox",
  "segmented",
  "chip",
  "search",
  "list",
  "row",
  "section",
  "card",
  "key-value",
  "stat",
  "notice",
  "live-region",
  "empty-state",
  "progress",
  "badge",
  "tag",
  "status-mark",
  "swatch",
  "avatar",
  "image",
  "sheet",
  "menu",
  "popover",
  "peek",
  "drawer",
  "bar",
  "toolbar",
  "message",
  "composer",
  "decision",
  "code",
  "virtual-list",
  "document-frame",
  "table",
  "tabs",
  "key",
  "sash",
  "file-drop",
] as const;
export type PrimitiveId = (typeof PRIMITIVE_IDS)[number];

/** Lazy content modules: rendered by their own subpaths, outside recipes. */
export const CONTENT_IDS = ["markdown", "terminal", "editor"] as const;
export type ContentId = (typeof CONTENT_IDS)[number];

/** The form an app is laid out for; the shell decides it, never a primitive. */
export const FORMS = ["phone", "desktop"] as const;
export type Form = (typeof FORMS)[number];

/** The primary pointer's precision. */
export const POINTER_KINDS = ["coarse", "fine"] as const;
export type PointerKind = (typeof POINTER_KINDS)[number];

/** The smallest hit box per pointer, in px: 44 for a finger, 24 for a mouse or pen (WCAG 2.5.8). */
export const HIT_MIN = { coarse: 44, fine: 24 } as const;

/** The ARIA roles a primitive may take (`none`: presentational). Identical in every theme. */
export const ARIA_ROLES = [
  "alert",
  "alertdialog",
  "article",
  "banner",
  "button",
  "checkbox",
  "code",
  "combobox",
  "dialog",
  "document",
  "feed",
  "form",
  "grid",
  "group",
  "heading",
  "img",
  "link",
  "list",
  "listbox",
  "listitem",
  "log",
  "main",
  "menu",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "navigation",
  "none",
  "option",
  "progressbar",
  "region",
  "row",
  "searchbox",
  "separator",
  "status",
  "switch",
  "tab",
  "tablist",
  "table",
  "textbox",
  "toolbar",
  "tree",
  "treeitem",
] as const;
export type AriaRole = (typeof ARIA_ROLES)[number];

/**
 * What a primitive can do: press, swipe open actions, open a peek, morph from its source, be a tree
 * node, or be an anchor (an AnchorRef can point at it, and it takes the "highlight" state).
 */
export const CAPABILITIES = ["press", "swipe", "peek", "morph", "tree", "anchor"] as const;
export type Capability = (typeof CAPABILITIES)[number];

/**
 * Build order of the renderers. 0: text, layout and static display. 1: controls, lists, rows and
 * notices. 2: overlays and conversation. 3: desktop and content-heavy primitives.
 */
export const TIERS = [0, 1, 2, 3] as const;
export type Tier = (typeof TIERS)[number];

/** Where a registry-driven variant axis takes its values from in the project's UiRegistry. */
export const REGISTRY_AXES = ["rowKinds", "states", "speakers"] as const;
export type RegistryAxis = (typeof REGISTRY_AXES)[number];

/** Narrows untrusted input (a stored theme's keys, an agent's page) to a primitive id. */
export function isPrimitiveId(value: unknown): value is PrimitiveId {
  return typeof value === "string" && (PRIMITIVE_IDS as readonly string[]).includes(value);
}

freezeAll(
  PRIMITIVE_IDS,
  CONTENT_IDS,
  FORMS,
  POINTER_KINDS,
  HIT_MIN,
  ARIA_ROLES,
  CAPABILITIES,
  TIERS,
  REGISTRY_AXES,
);
