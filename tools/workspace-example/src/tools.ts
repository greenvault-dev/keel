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
export const ChangesSchema = z.strictObject({ changes: z.array(ChangeSchema).min(1) });
/** The draft as it reads when the answer comes. */
export const DRAFT = "draft";
export const VERSION: RegExp = /^(?:draft|[1-9]\d*)$/;
/** The number of a saved revision, or the draft. */
const version = z.string().regex(VERSION);
export const LookSchema = z.strictObject({
  version: z.union([version, z.literal("approved")]).exactOptional(),
});
/** The name of the tool that sends, as the chat gets it. */
export const SEND_TOOL = "mcp__report__send_report";
export const SendSchema = z.strictObject({
  to: z.string().min(1).max(80),
  /** Its title, so that the question names it. */
  report: z.string().min(1),
  version,
});
export const SentSchema = z.object({
  to: z.string(),
  report: z.string(),
  revision: z.number(),
  /** The suggestions that were open then and are not in what went out. */
  open: z.number().exactOptional(),
});
export type Sent = z.infer<typeof SentSchema>;
/** What the tool answers: the record, with what the report says that went out. */
export const DeliveredSchema = SentSchema.extend({ content: ReportSchema.exactOptional() });
export const workbookTools = {
  read: "read_workbook",
  edit: "edit_workbook",
  suggest: "suggest_cells",
} as const;
export const slideTools = {
  read: "read_slide",
  edit: "edit_slide",
  suggest: "suggest_slide",
} as const;
export const ReadSchema = z.object({
  selection: z.string().exactOptional(),
  title: z.string(),
  /** The draft, or the revision that was asked for. */
  report: ReportSchema,
  newest: z.number(),
  /** Pin a request for the approved copy to the revision that was read. */
  approved: z.number().int().positive().exactOptional(),
});
export const OutcomeSchema = z.object({
  applied: z.array(z.string()),
  suggested: z.array(z.string()),
});
export const ChangedSchema = OutcomeSchema.extend({
  /** The report afterwards, with what the author wrote meanwhile. */
  report: ReportSchema,
});
/** A source that the task may read, by its ID. */
export const LookUpSchema = z.strictObject({ source: z.string().min(1) });
/** A job for a task of its own: its name, its first message and the sources that it may read. */
export const StartSchema = z.strictObject({
  title: z.string().trim().min(1).max(80),
  request: z.string().trim().min(1),
  reads: z.array(z.string().min(1)).exactOptional(),
});

/** Opens the answer of a tool that ran and failed. A step that was not allowed has other words. */
export const FAILED = "The step failed. ";
/** Why a report was not sent: its figures changed after the assistant had read it. */
export const MOVED =
  "Nothing was sent, because the numbers behind the total or a sentence changed.";
/** The tab could not confirm that all typing was stored before an automatic send. */
export const UNSAVED = "Nothing was sent, because the draft could not be saved.";
/** Why a report was not sent: the person wrote something that the assistant has not read. */
export const WAITS = "Nothing was sent, because a message was waiting. It is read first.";
/** Ends a call that holds back on purpose. Nothing went wrong, so its answer says only the reason. */
export class HeldBack extends Error {}
/** What became of a call that the app never finished: nothing. A tool says this once it has looked. */
export const UNDONE =
  "The app stopped before this step did anything. Do it again if it is still needed.";

const STOPPED = "The last answer was cut off, and then the person wrote this instead: ";
/** Tells the assistant that a message does not go on with what was cut off before it. */
export const insteadNote = (text: string): string => STOPPED + JSON.stringify(text);
/** The message that such a note is about. */
export function insteadOf(system: string): string | undefined {
  const line = system.split("\n").find((text) => text.startsWith(STOPPED));
  return line && z.string().parse(JSON.parse(line.slice(STOPPED.length)));
}
