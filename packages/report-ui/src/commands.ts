import type { MessageRef } from "@keel-kit/copy";
import { type MenuItemProps, uiWord } from "@keel-kit/ui-contracts";
import { word } from "./copy.ts";

export { reportCopy } from "./copy.ts";
export { workbookCopy } from "./workbook-copy.ts";

/** The name of a saved version. With `approval` it names the frozen copy of it, which is `superseded` once a
 * later one was approved. */
export function versionName(revision: number, approval?: "approved" | "superseded"): MessageRef {
  return word(approval ?? "revision", { n: revision });
}

/** What can be done with a saved version in the place that shows it. Leave out what does not apply. */
export interface VersionActions {
  readonly open?: (() => void) | undefined;
  /** Open the text that is being worked on. */
  readonly openDraft?: (() => void) | undefined;
  /** Compare it with the draft. */
  readonly compare?: (() => void) | undefined;
  /** Go to the message in the chat that it came from. */
  readonly source?: (() => void) | undefined;
  /** Its address, to copy. */
  readonly link?: string | undefined;
  /** Put it into the draft again. */
  readonly restore?: (() => void) | undefined;
  readonly approve?: (() => void) | undefined;
}
export type VersionCommand = MenuItemProps<never>;

/** The commands for a saved version, with the same names, words and order wherever it is listed. */
export function versionCommands(actions: VersionActions): VersionCommand[] {
  const { open, openDraft, compare, source, link, restore, approve } = actions;
  const items: (VersionCommand | undefined | "")[] = [
    open && { id: "open", section: "version", label: word("open"), run: open },
    openDraft && {
      id: "open-draft",
      section: "version",
      label: word("openDraft"),
      run: openDraft,
    },
    compare && {
      id: "compare",
      section: "version",
      label: word("compareDraft"),
      run: compare,
    },
    restore && {
      id: "restore",
      section: "version",
      label: word("restore"),
      run: restore,
    },
    source && { id: "source", section: "origin", label: word("source"), run: source },
    link && {
      id: "copy-link",
      section: "share",
      label: uiWord("copyLink"),
      copy: link,
    },
    approve && {
      id: "approve",
      section: "share",
      label: word("approve"),
      run: approve,
    },
  ];
  return items.filter((item) => !!item);
}
