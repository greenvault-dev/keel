// Presence: whether an owner has a visible tab, so a push to someone already looking is skipped.

import { z } from "zod";

/** A tab id: 1 to 128 word characters, dots or dashes. */
const TAB = /^[\w.-]{1,128}$/;

/** The body of the app's presence route: one tab's id and whether it is visible now. */
export const presenceReportSchema: z.ZodType<{ tab: string; visible: boolean }> = z.strictObject({
  tab: z.string().regex(TAB),
  visible: z.boolean(),
});

/** Visible tabs per owner. A report counts for a window; a tab that stops reporting expires. */
export interface Presence {
  report(owner: string, tab: string, visible: boolean): Promise<void>;
  visible(owner: string): Promise<boolean>;
}
