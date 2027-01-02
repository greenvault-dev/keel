import type { PrimitiveId } from "@keel-kit/ui-contracts";

/** What people call a component when they do not know its name here. */
export const COMPONENT_WORDS = {
  avatar: ["profile picture"],
  checkbox: ["tick box"],
  composer: ["chat input", "message box"],
  decision: ["approval card"],
  "empty-state": ["skeleton", "loading state", "error state"],
  field: ["text input", "textarea", "select", "combobox"],
  "file-drop": ["file upload", "file picker", "dropzone", "drag and drop"],
  menu: ["dropdown", "context menu", "right click"],
  notice: ["toast", "snackbar", "alert", "banner"],
  popover: ["tooltip", "floating panel"],
  progress: ["spinner", "loader", "progress bar"],
  sash: ["split pane", "resizer"],
  segmented: ["radio group", "toggle group"],
  sheet: ["modal", "dialog", "bottom sheet", "confirmation dialog", "popup"],
  switch: ["toggle"],
  table: ["data grid"],
  "virtual-list": ["infinite scroll", "windowing", "long list"],
} as const satisfies Partial<Record<PrimitiveId, readonly string[]>>;
