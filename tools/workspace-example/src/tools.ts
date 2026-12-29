// What the assistant's tools take and answer. The host checks it, the assistant reads it, and the chat words it.
import { ReportSchema } from "@keel-kit/documents";
import { z } from "zod";

/** One topic the author can undo or decide by itself: other words in some places, or new blocks at the end. */
const ChangeSchema = z.strictObject({
  title: z.string().min(1),
  /** The title of a change this one relies on. */
  needs: z.string().exactOptional(),
  /** The places it was worked out from: the table, and each figure in `edits` that somebody gave. The report warns
   * once they read otherwise. */
  restsOn: z.array(z.string()).min(1).exactOptional(),
  edits: z
    .array(z.strictObject({ place: z.string(), before: z.string(), after: z.string() }))
    .exactOptional(),
  add: z
    .array(
      z.union([
        z.strictObject({ kind: z.enum(["heading", "paragraph"]), text: z.string().min(1) }),
        z.strictObject({
          kind: z.literal("table"),
          rows: z.array(z.array(z.string()).min(1)).min(1),
          /** The rows with figures that somebody gave. The rest of the change is worked out from them. */
          given: z.array(z.int().positive()),
        }),
      ]),
    )
    .exactOptional(),
});
export type Change = z.infer<typeof ChangeSchema>;
/** What the assistant's tools take and answer. The tools check their input with the same shapes. */
export const ChangesSchema = z.strictObject({ changes: z.array(ChangeSchema).min(1) });
/** The draft as it reads when the answer comes. */
export const DRAFT = "draft";
export const VERSION: RegExp = /^(?:draft|[1-9]\d*)$/;
/** The number of a saved revision, or the draft. */
const version = z.string().regex(VERSION);
export const LookSchema = z.strictObject({ version: version.exactOptional() });
export const SendSchema = z.strictObject({
  to: z.string().min(1).max(80),
  /** Its title, so that the question names it. */
  report: z.string().min(1),
  version,
});
export const SentSchema = z.object({ to: z.string(), report: z.string(), revision: z.number() });
export const ReadSchema = z.object({
  title: z.string(),
  /** The draft, or the revision that was asked for. */
  report: ReportSchema,
  /** The number of the revision the draft is equal to. Null with changes that are not saved. */
  saved: z.number().nullable(),
  newest: z.number(),
});
export const ChangedSchema = z.object({
  applied: z.array(z.string()),
  suggested: z.array(z.string()),
  /** The report afterwards, with what the author wrote meanwhile. */
  report: ReportSchema,
});
/** Opens the answer of a tool that ran and failed. A step that was not allowed has other words. */
export const FAILED = "The step failed. ";
/** Why a report was not sent: its figures changed after the assistant had read it. */
export const MOVED = "The total or a sentence was written for other numbers.";
