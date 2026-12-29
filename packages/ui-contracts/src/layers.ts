// The app-wide stack of what lies over the page. A renderer's sheets, drawers, menus and popovers register with
// a LayerHost while they are open, so one press of Back closes the top one. app-shell owns the host.

import type { Cancel } from "@keel-kit/base";
import type { Variant } from "./contracts.ts";
import { freezeAll } from "./frozen.ts";

/** What a layer is, which decides what it lies above. */
export const LAYER_KINDS = [
  "drawer",
  "dock",
  "sheet",
  "popover",
  "peek",
  "menu",
  "overlay",
] as const;
export type LayerKind = (typeof LAYER_KINDS)[number];

/** Something open over the page. A side pane on a wide screen is layout, not a layer. */
export interface Layer {
  /** Unique among the open layers of one host. */
  readonly id: string;
  readonly kind: LayerKind;
  /** The order among sheets, as in SheetProps. */
  readonly rank?: number;
  readonly sheetKind?: Variant<"sheet">;
  /** false: Back neither closes it nor reaches anything below it. */
  readonly dismissible?: boolean;
  /** Asks the owner to close it. The layer stays registered until the owner does. */
  dismiss(): void;
}

export interface LayerHost {
  /** Adds an open layer. The Cancel takes it out again. */
  register(layer: Layer): Cancel;
  /** Asks the top layer to close. True when a layer took the press, also one that is not dismissible. */
  dismiss(): boolean;
}

freezeAll(LAYER_KINDS);
