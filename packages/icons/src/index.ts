// Glyphs as path data on a 24-unit grid. The web draws them as inline SVG and native as react-native-svg,
// both from iconDrawing; iconSvg writes the same drawing as a string. A theme sets only the stroke weight.
import { rectPath } from "./shapes.ts";

export {
  type IconDrawing,
  type IconPaint,
  type IconSvgAttribute,
  type IconSvgElement,
  type IconSvgOptions,
  iconDrawing,
  iconSvg,
} from "./svg.ts";

/**
 * One drawn part of a glyph: a path or a circle. `fill: "current"` marks a shape that is filled
 * instead of stroked; iconDrawing in ./svg.ts owns how each shape is drawn.
 */
export type IconShape =
  | { readonly d: string; readonly fill?: "none" | "current" }
  | {
      readonly circle: readonly [cx: number, cy: number, r: number];
      readonly fill?: "none" | "current";
    };

/** A glyph: shapes on the 24 × 24 grid, drawn inside it. */
export interface IconGlyph {
  readonly grid: 24;
  readonly shapes: readonly IconShape[];
}

/** The closed generic base set. A theme never swaps it; a project adds its own ids with defineIcons. */
export const BASE_ICON_IDS = [
  "add",
  "archive",
  "arrow-down",
  "arrow-left",
  "arrow-right",
  "arrow-up",
  "attach",
  "calendar",
  "check",
  "check-circle",
  "chevron-down",
  "chevron-left",
  "chevron-right",
  "chevron-up",
  "clock",
  "close",
  "copy",
  "delete",
  "download",
  "edit",
  "error",
  "filter",
  "home",
  "info",
  "link",
  "lock",
  "menu",
  "more",
  "pin",
  "unpin",
  "refresh",
  "search",
  "send",
  "settings",
  "share",
  "sort",
  "star",
  "stop",
  "upload",
  "user",
  "warning",
  "mic",
  "image",
  "external",
  "undo",
  "redo",
  "cut",
  "paste",
  "comment",
] as const;
export type BaseIconId = (typeof BASE_ICON_IDS)[number];

type Fill = "current" | undefined;

const path = (d: string, fill?: Fill): IconShape =>
  Object.freeze(fill === undefined ? { d } : { d, fill });

const circle = (cx: number, cy: number, r: number, fill?: Fill): IconShape =>
  Object.freeze(
    fill === undefined
      ? { circle: Object.freeze([cx, cy, r] as const) }
      : { circle: Object.freeze([cx, cy, r] as const), fill },
  );

const glyph = (...shapes: IconShape[]): IconGlyph =>
  Object.freeze({ grid: 24, shapes: Object.freeze(shapes) });

const PIN = "M9 3.5h6l-1 6 3.5 3v1.5h-11V12.5l3.5-3z";
const RING = (): IconShape => circle(12, 12, 9);

/** The drawing of every base id. Line glyphs, tuned by eye on the 24 grid. */
export const BASE_ICONS: Readonly<Record<BaseIconId, IconGlyph>> = Object.freeze({
  add: glyph(path("M12 5v14M5 12h14")),
  archive: glyph(
    path(rectPath(3, 4, 18, 5, 1.5)),
    path("M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4"),
  ),
  "arrow-down": glyph(path("M12 5v14M6 13l6 6 6-6")),
  "arrow-left": glyph(path("M19 12H5M11 6l-6 6 6 6")),
  "arrow-right": glyph(path("M5 12h14M13 6l6 6-6 6")),
  "arrow-up": glyph(path("M12 19V5M6 11l6-6 6 6")),
  attach: glyph(
    path(
      "M20 11.5l-8.1 8.1a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8",
    ),
  ),
  calendar: glyph(path(rectPath(3.5, 5, 17, 15.5, 2)), path("M3.5 10h17M8 3v4M16 3v4")),
  check: glyph(path("M5 12.5l4.5 4.5L19 7.5")),
  "check-circle": glyph(RING(), path("M8 12.4l2.8 2.8L16.2 9.6")),
  "chevron-down": glyph(path("M6 9l6 6 6-6")),
  "chevron-left": glyph(path("M15 6l-6 6 6 6")),
  "chevron-right": glyph(path("M9 6l6 6-6 6")),
  "chevron-up": glyph(path("M6 15l6-6 6 6")),
  clock: glyph(RING(), path("M12 7v5l3 2")),
  close: glyph(path("M6.5 6.5l11 11M17.5 6.5l-11 11")),
  copy: glyph(
    path(rectPath(8.5, 8.5, 11.5, 11.5, 2.5)),
    path("M15.5 8.5V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7.5a2 2 0 0 0 2 2h2.5"),
  ),
  delete: glyph(path("M4 6.5h16M9.5 6.5V4h5v2.5M6.5 6.5l1 13.5h9l1-13.5")),
  download: glyph(path("M12 4v11M7 10l5 5 5-5M5 20h14")),
  edit: glyph(path("M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z")),
  error: glyph(RING(), path("M12 7.5v5.5"), circle(12, 16.6, 1.2, "current")),
  filter: glyph(path("M4 7h16M7 12h10M10 17h4")),
  home: glyph(
    path("M4 10.5L12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5H15v-6H9v6H5.5A1.5 1.5 0 0 1 4 19z"),
  ),
  info: glyph(RING(), path("M12 11v5.5"), circle(12, 7.8, 1.2, "current")),
  link: glyph(
    path("M10 14a4 4 0 0 0 5.7 0l3.1-3.1a4 4 0 0 0-5.7-5.7l-1.4 1.4"),
    path("M14 10a4 4 0 0 0-5.7 0l-3.1 3.1a4 4 0 0 0 5.7 5.7l1.4-1.4"),
  ),
  lock: glyph(path(rectPath(5, 11, 14, 9.5, 2)), path("M8 11V8a4 4 0 0 1 8 0v3")),
  menu: glyph(path("M4 7h16M4 12h16M4 17h10")),
  more: glyph(
    circle(6, 12, 1.6, "current"),
    circle(12, 12, 1.6, "current"),
    circle(18, 12, 1.6, "current"),
  ),
  pin: glyph(path(PIN), path("M12 14.5V21")),
  unpin: glyph(path(PIN), path("M12 14.5V21M4 4l16 16")),
  refresh: glyph(path("M19.5 12a7.5 7.5 0 1 1-2.2-5.3"), path("M19.5 4.5v4.5H15")),
  search: glyph(circle(11, 11, 6.5), path("M20 20l-4.3-4.3")),
  send: glyph(path("M20.5 3.5L3.5 10l7 3.5 3.5 7z"), path("M20.5 3.5l-10 10")),
  settings: glyph(path("M4 7h9M17 7h3M4 17h3M11 17h9"), circle(15, 7, 2), circle(9, 17, 2)),
  share: glyph(
    path("M12 15V4M8 8l4-4 4 4"),
    path(
      "M8 11H6.5A1.5 1.5 0 0 0 5 12.5v6A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5v-6a1.5 1.5 0 0 0-1.5-1.5H16",
    ),
  ),
  sort: glyph(path("M7 4v16M3.5 16.5L7 20l3.5-3.5M17 20V4M13.5 7.5L17 4l3.5 3.5")),
  star: glyph(path("M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.8z")),
  stop: glyph(path(rectPath(7, 7, 10, 10, 2.5), "current")),
  upload: glyph(path("M12 15V4M7 9l5-5 5 5M5 20h14")),
  user: glyph(circle(12, 8, 4), path("M4.5 20.5a7.5 7.5 0 0 1 15 0")),
  warning: glyph(
    path("M10.3 4.3L2.9 17.5a2 2 0 0 0 1.7 3h14.8a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0z"),
    path("M12 9.5v4"),
    circle(12, 17, 1.2, "current"),
  ),
  mic: glyph(path(rectPath(9, 3, 6, 11, 3)), path("M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21")),
  image: glyph(
    path(rectPath(3.5, 4.5, 17, 15, 2.5)),
    circle(9, 9.5, 1.5),
    path("M20.5 15l-5-5L5 19.5"),
  ),
  external: glyph(
    path("M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"),
  ),
  undo: glyph(path("M9 14L4 9l5-5"), path("M4 9h10.5a5.5 5.5 0 0 1 0 11H11")),
  redo: glyph(path("M15 14l5-5-5-5"), path("M20 9H9.5a5.5 5.5 0 0 0 0 11H13")),
  cut: glyph(circle(6.5, 6.5, 3), circle(6.5, 17.5, 3), path("M8.8 8.5L20 19M8.8 15.5L20 5")),
  paste: glyph(
    path("M8.5 5H7a2 2 0 0 0-2 2v11.5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-1.5"),
    path(rectPath(8.5, 3, 7, 4, 1.5)),
  ),
  comment: glyph(
    path(
      "M6 4.5h12a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2h-6.5L7 20.5V17H6a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2z",
    ),
  ),
});

/** A closed set of glyphs: every id in `ids` has its glyph in `glyphs`. */
export interface IconSet<Id extends string> {
  readonly ids: readonly Id[];
  readonly glyphs: Readonly<Record<Id, IconGlyph>>;
}

/**
 * The keys of `T` that read as numbers, mapped to never. JavaScript lists keys that are array indices first
 * and ascending, so such an id could not keep its written place; a number is not a name either.
 */
type NoNumericIds<T> = {
  readonly [K in keyof T as K extends number | `${number}` ? K : never]: never;
};

/**
 * Closes a project's set on top of the base set: the base ids first, then the extra ids in their written
 * order. An extra id that names a base id redraws it and keeps the base id's place. An id that reads as a
 * number is a type error; from untyped code it is listed before the other extra ids, in ascending order.
 */
export function defineIcons<const T extends Record<string, IconGlyph>>(
  extra: T & NoNumericIds<T>,
): IconSet<BaseIconId | (keyof T & string)> {
  type Id = BaseIconId | (keyof T & string);
  const base = new Set<string>(BASE_ICON_IDS);
  const own = Object.keys(extra).filter((id) => !base.has(id)) as (keyof T & string)[];
  const ids: Id[] = [...BASE_ICON_IDS, ...own];
  const glyphs = { ...BASE_ICONS, ...extra } as Record<Id, IconGlyph>;
  return Object.freeze({ ids: Object.freeze(ids), glyphs: Object.freeze(glyphs) });
}

export { ICON_STROKES, type IconStroke } from "./stroke.ts";
