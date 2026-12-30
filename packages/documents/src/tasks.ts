import { z } from "zod";
import type { DocumentResult, Origin } from "./model.ts";
import { OriginSchema } from "./schema.ts";

export type DocumentSummary = Library["documents"][number];
export interface TaskIndex {
  list(): Promise<DocumentResult<Library>>;
}
export interface OriginResolver {
  resolve(query: OriginQuery): Promise<DocumentResult<SourceRequest>>;
}

const id = z.string().min(1);
export type Task = z.output<typeof TaskSchema>;
export const TaskSchema: z.ZodType<{
  id: string;
  title: string;
  sessionKey: string;
  /** The documents that it may change. */
  documentIds: string[];
  /** The message in another conversation that started it. A task that a person made has none. */
  startedBy?: Origin;
  /** What it may read and never changes, beside its documents. An entry is a document, or any other source that the
   * host knows by this ID. Only a source that no library lists needs a `title`, because a document has its own there. */
  reads?: { id: string; title?: string }[];
}> = z.strictObject({
  id,
  title: id,
  sessionKey: id,
  documentIds: z.array(id),
  startedBy: OriginSchema.exactOptional(),
  reads: z.array(z.strictObject({ id, title: id.exactOptional() })).exactOptional(),
});
/** The record that a conversation keeps of a task that it started. `sessionKey` is the conversation of the task, and
 * `turnId` the turn that started it. What the task does now is read from its own conversation. */
export type TaskStarted = z.output<typeof TaskStartedSchema>;
export const TaskStartedSchema: z.ZodType<{
  type: "task.started";
  taskId: string;
  sessionKey: string;
  title: string;
  turnId?: string;
}> = z.strictObject({
  type: z.literal("task.started"),
  taskId: id,
  sessionKey: id,
  title: id,
  turnId: id.exactOptional(),
});
export type Library = z.output<typeof LibrarySchema>;
export const LibrarySchema: z.ZodType<{
  tasks: Task[];
  documents: {
    id: string;
    title: string;
    head: string;
    revisionNumber?: number;
    approved?: boolean;
    pending?: number;
  }[];
}> = z.strictObject({
  tasks: z.array(TaskSchema),
  documents: z.array(
    z.strictObject({
      id,
      title: id,
      head: id,
      revisionNumber: z.int().positive().exactOptional(),
      approved: z.boolean().exactOptional(),
      pending: z.int().nonnegative().exactOptional(),
    }),
  ),
});
/** A saved link names its revision. A proposal names its base and may identify the exact change. An
 * edit names what it changed and what is left for the author to decide, each by change group. A result names the
 * revision that holds the report as a task left it, and has no number. The turn that made it keeps the link with its
 * answer, also when the event arrives late. */
export type DocumentOutput = z.output<typeof DocumentOutputSchema>;
const place = {
  type: z.literal("document.output"),
  documentId: id,
  revisionId: id,
  title: id,
  turnId: id.exactOptional(),
};
const link = { ...place, revisionNumber: z.int().positive() };
const named = z.strictObject({ id, title: id });
export const DocumentOutputSchema: z.ZodType<
  {
    type: "document.output";
    documentId: string;
    revisionId: string;
    title: string;
    turnId?: string;
  } & (
    | { kind: "saved"; revisionNumber: number; changeId?: string }
    | { kind: "proposed"; revisionNumber: number; changeId?: string }
    | {
        kind: "edited";
        revisionNumber: number;
        changeId: string;
        applied: { id: string; title: string }[];
        suggested: { id: string; title: string }[];
      }
    | { kind: "result" }
  )
> = z.discriminatedUnion("kind", [
  z.strictObject({ ...link, kind: z.enum(["saved", "proposed"]), changeId: id.exactOptional() }),
  z.strictObject({
    ...link,
    kind: z.literal("edited"),
    changeId: id,
    applied: z.array(named).min(1),
    suggested: z.array(named),
  }),
  z.strictObject({ ...place, kind: z.literal("result") }),
]);
export type SourceRequest = z.output<typeof SourceRequestSchema>;
export const SourceRequestSchema: z.ZodType<{
  origin: Origin;
  text: string;
}> = z.strictObject({
  origin: OriginSchema,
  text: z.string(),
});
export type OriginQuery = z.output<typeof OriginQuerySchema>;
export const OriginQuerySchema: z.ZodType<{
  documentId: string;
  revisionId: string;
  origin: Origin;
}> = z.strictObject({
  documentId: id,
  revisionId: id,
  origin: OriginSchema,
});
