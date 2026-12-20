import { z } from "zod";
import type { DocumentResult, Origin } from "./model.ts";
import { OriginSchema } from "./schema.ts";

export interface Task {
  id: string;
  title: string;
  sessionKey: string;
  documentIds: string[];
}
export interface DocumentSummary {
  id: string;
  title: string;
  head: string;
}
export interface Library {
  tasks: Task[];
  documents: DocumentSummary[];
}
export interface TaskIndex {
  list(): Promise<DocumentResult<Library>>;
}
export interface OriginQuery {
  documentId: string;
  revisionId: string;
  origin: Origin;
}
export interface SourceRequest {
  origin: Origin;
  text: string;
}
export interface OriginResolver {
  resolve(query: OriginQuery): Promise<DocumentResult<SourceRequest>>;
}

const id = z.string().min(1);
export const TaskSchema: z.ZodType<Task> = z.strictObject({
  id,
  title: id,
  sessionKey: id,
  documentIds: z.array(id),
});
export const LibrarySchema: z.ZodType<Library> = z.strictObject({
  tasks: z.array(TaskSchema),
  documents: z.array(z.strictObject({ id, title: id, head: id })),
});
export const SourceRequestSchema: z.ZodType<SourceRequest> = z.strictObject({
  origin: OriginSchema,
  text: z.string(),
});
export const OriginQuerySchema: z.ZodType<OriginQuery> = z.strictObject({
  documentId: id,
  revisionId: id,
  origin: OriginSchema,
});
