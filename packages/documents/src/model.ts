import type { FailureOf, Failures, Result } from "@keel-kit/result";
import { defineFailures } from "@keel-kit/result";
import { z } from "zod";

import type {
  Comment,
  DocumentOperation,
  DocumentState,
  Origin,
  Replacement,
  Report,
} from "./schema.ts";

export type * from "./schema.ts";

export interface NewDocument {
  id: string;
  title: string;
  report: Report;
  revisionId: string;
  origin?: Origin;
  comments?: Comment[];
  author: string;
  suggestOnly?: boolean;
  /** When it was made, in milliseconds since 1970. */
  at?: number;
}
export interface Projection {
  report: Report;
  comments: Comment[];
  edits: Replacement[];
  unresolved: string[];
}
export const DocumentFailures: Failures<{
  invalid: {};
  conflict: {};
  unavailable: {};
  forbidden: {};
  offline: {};
}> = defineFailures({
  invalid: z.object({}),
  conflict: z.object({}),
  unavailable: z.object({}),
  forbidden: z.object({}),
  offline: z.object({}),
});
export type DocumentFailure = FailureOf<typeof DocumentFailures>;
export type DocumentResult<T> = Result<T, DocumentFailure>;
export interface DocumentStore {
  load(documentId: string): Promise<DocumentResult<DocumentState>>;
  apply(operation: DocumentOperation): Promise<DocumentResult<DocumentState>>;
}
