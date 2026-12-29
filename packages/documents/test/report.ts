import {
  applyDocument,
  createDocument,
  type DocumentCommand,
  type DocumentResult,
  type DocumentState,
  DocumentStateSchema,
  operationFor,
  type Replacement,
  type Report,
  type TextBlock,
} from "../src/index.ts";

export function paragraph(text: string, id = "body"): TextBlock {
  return { id, text, kind: "paragraph", marks: [] };
}
export function report(text: string, note = "Note"): Report {
  return { blocks: [paragraph(text), paragraph(note, "note")] };
}
export function seed(draft: Report = report("Old")): DocumentState {
  return createDocument({
    id: "report",
    author: "author",
    title: "Output",
    report: draft,
    revisionId: "one",
  });
}
export function apply(
  state: DocumentState,
  command: DocumentCommand,
): DocumentResult<DocumentState> {
  return applyDocument(state, operationFor(state, "op-" + state.generation, command));
}
export function step(state: DocumentState, command: DocumentCommand): DocumentState {
  const result = apply(state, command);
  if (!result.ok) throw new Error(result.error.message);
  return DocumentStateSchema.parse(JSON.parse(JSON.stringify(result.value)));
}
export function replace(id: string, before: string, after: string, from = 0): Replacement {
  return { range: { id, from, to: from + before.length }, before, after };
}
