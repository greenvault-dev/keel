import type { FailureOf, Failures, Result } from "@keel-kit/result";
import { defineFailures } from "@keel-kit/result";
import { z } from "zod";

export interface Mark {
  from: number;
  to: number;
  kind: "strong" | "em";
}
export interface Cell {
  id: string;
  text: string;
  marks: Mark[];
}
export interface TextBlock extends Cell {
  kind: "heading" | "paragraph";
}
export interface TableBlock {
  id: string;
  kind: "table";
  rows: { id: string; cells: Cell[] }[];
}
export type Block = TextBlock | TableBlock;
export interface Report {
  blocks: Block[];
}
/** Half-open UTF-16 offsets within one text block or cell. */
export interface TextRange {
  backward?: boolean;
  id: string;
  from: number;
  to: number;
}
export interface Origin {
  sessionKey: string;
  turnId: string;
  itemId: string;
}
export interface Comment {
  id: string;
  text: string;
  range: TextRange | null;
}
export interface CommentMapping {
  id: string;
  range: TextRange | null;
}
export interface Replacement {
  range: TextRange;
  before: string;
  after: string;
  marks?: Mark[];
}
export interface ChangeGroup {
  id: string;
  title: string;
  edits: Replacement[];
  dependsOn?: string[];
  /** Generation used after explicitly choosing a new target. */
  retargetedAt?: number;
  /** Additional affected group IDs whose matching correction must be resolved. */
  affects?: string[];
  /** A structural edit carries the original and desired shape. */
  structure?: { before: Report; after: Report };
  status: "pending" | "accepted" | "rejected" | "undone";
}
export interface ChangeSet {
  id: string;
  documentId: string;
  base: string;
  generation: number;
  origin?: Origin;
  manual?: true;
  mappings?: CommentMapping[];
  groups: ChangeGroup[];
}
export interface Revision {
  id: string;
  generation: number;
  author: string;
  parents: string[];
  report: Report;
  origins: Origin[];
  groupIds: string[];
  conflicts: string[];
}
export interface ApprovedCopy {
  id: string;
  revisionId: string;
  report: Report;
}
export interface DocumentState {
  version: 1;
  kind: "report";
  id: string;
  title: string;
  author: string;
  head: string;
  generation: number;
  draft: Report;
  comments: Comment[];
  revisions: Revision[];
  approved: ApprovedCopy[];
  changes: ChangeSet[];
  history: HistoryEntry[];
  restoredFrom?: string;
}
export interface HistoryEntry {
  generation: number;
  before: Report;
  after: Report;
  groupId?: string;
  edits?: Replacement[];
  inverse?: Replacement[];
}
export interface NewDocument {
  id: string;
  title: string;
  report: Report;
  revisionId: string;
  origin?: Origin;
  comments?: Comment[];
  author: string;
}
export type DocumentCommand =
  | { kind: "edit"; report: Report; mappings?: CommentMapping[] }
  | { kind: "save"; revisionId: string }
  | { kind: "approve"; revisionId: string; copyId: string }
  | { kind: "restore"; revisionId: string; replaceDraft?: boolean }
  | { kind: "propose"; change: ChangeSet }
  | { kind: "suggest"; id: string; title: string; report: Report; mappings?: CommentMapping[] }
  | { kind: "accept"; groupId: string; mappings?: CommentMapping[] }
  | { kind: "retarget"; groupId: string; edits: Replacement[] }
  | { kind: "reject"; groupId: string }
  | { kind: "undo"; groupId: string; mappings?: CommentMapping[] }
  | { kind: "comment"; comment: Comment }
  | { kind: "reattach"; commentId: string; range: TextRange | null };
export interface DocumentOperation {
  id: string;
  documentId: string;
  head: string;
  generation: number;
  command: DocumentCommand;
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
