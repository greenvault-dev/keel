import { createDocument, operationFor, projectChange, type Report } from "@keel-kit/documents";
import { memoryDocumentStore } from "@keel-kit/documents/testing/document-store";
import { expect, it } from "vitest";
import { createDraft } from "../src/draft.ts";
import { reconcile } from "../src/reconcile.ts";

function paragraph(id: string, text: string) {
  return { id, kind: "paragraph" as const, text, marks: [] };
}
function report(a: string, b: string): Report {
  return { blocks: [paragraph("first", a), paragraph("second", b)] };
}
const seed = createDocument({
  id: "report",
  revisionId: "one",
  author: "author",
  title: "Output",
  report: report("First", "Second"),
});
function writer() {
  const store = memoryDocumentStore(seed);
  let id = 0;
  const draft = createDraft(seed.id, store, { next: () => String(++id) });
  return { store, draft };
}

it("proposes only local changes against the latest draft even after a second writer intervenes", async () => {
  const { store, draft } = writer();
  await draft.load();
  const remote = await store.apply(
    operationFor(seed, "other", { kind: "edit", report: report("Competing", "Updated") }),
  );
  if (!remote.ok) throw remote.error;
  await draft.command({ kind: "edit", report: report("Mine", "Second") });
  expect(draft.get().local).toEqual(report("Mine", "Updated"));
  const latest = report("Competing", "Again");
  await store.apply(operationFor(remote.value, "later", { kind: "edit", report: latest }));
  async function keep() {
    const settled = Promise.withResolvers<void>();
    const cancel = draft.subscribe(() => {
      const view = draft.get();
      if (view.failure || (!view.pending && view.state?.changes.length)) settled.resolve();
    });
    draft.choose("local");
    await settled.promise;
    cancel();
  }
  await keep();
  expect(draft.get().local).toEqual(report("Mine", "Again"));
  await keep();
  const result = await store.load(seed.id);
  if (!result.ok) throw result.error;
  expect(result.value.draft).toEqual(latest);
  const group = result.value.changes[0]!.groups[0]!;
  expect(group.edits.map((edit) => edit.range.id)).toEqual(["first"]);
  const projection = projectChange(result.value, group.id);
  if (!projection.ok) throw projection.error;
  expect(projection.value.report).toEqual(report("Mine", "Again"));
});

it("keeps disjoint typing in the same paragraph alongside incoming insertions and removals", () => {
  const base = report("East and west", "Second");
  const remote = { blocks: [paragraph("new", "Third"), paragraph("first", "East and north")] };
  const merged = reconcile(base, report("South and west", "Second"), remote);
  expect(merged).toEqual({
    overlap: false,
    report: { blocks: [paragraph("new", "Third"), paragraph("first", "South and north")] },
  });
});

function table(a: string, b: string): Report {
  const cells = [
    { id: "a", text: a, marks: [] },
    { id: "b", text: b, marks: [] },
  ];
  return { blocks: [{ kind: "table", id: "t", rows: [{ id: "r", cells }] }] };
}

it("keeps unrelated cells when both writers change one quantity", () => {
  expect(reconcile(table("5", "6"), table("8", "6"), table("7", "9"))).toEqual({
    overlap: true,
    report: table("8", "9"),
  });
});

it("reports a changed draft on arrival and clears the notice on an unchanged reopen", async () => {
  const { store, draft } = writer();
  await draft.load();
  await store.apply(
    operationFor(seed, "other", { kind: "edit", report: report("Competing", "Updated") }),
  );
  await draft.load();
  expect(draft.get().updated).toBe(true);
  await draft.load();
  expect(draft.get().updated).toBe(false);
});
