import {
  createDocument,
  DocumentFailures,
  operationFor,
  projectChange,
  type Report,
  reconcile,
  type UnsavedDraft,
  UnsavedDraftSchema,
  type UnsavedStore,
} from "@keel-kit/documents";
import { memoryDocumentStore } from "@keel-kit/documents/testing/document-store";
import { expect, it } from "vitest";
import { createDraft, type Draft } from "../src/draft.ts";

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

it("proposes only local changes against the draft as it is then, without asking a second time", async () => {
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
  expect(draft.get().failure).toBeUndefined();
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

const idle = (draft: Draft) => expect.poll(() => draft.get().failure).toBe("invalid");
const suggested = (draft: Draft) => draft.get().state?.changes[0]?.groups[0]?.edits[0]?.after;
it("keeps a suggestion that the store refuses, over a reload and until the author discards it", async () => {
  const store = memoryDocumentStore(seed);
  let refuses = true,
    id = 0,
    left: UnsavedDraft | null = null;
  const refusing: typeof store = {
    ...store,
    apply: async (operation) =>
      refuses && operation.command.kind === "propose"
        ? { ok: false, error: DocumentFailures.make("invalid", "Refused") }
        : store.apply(operation),
  };
  const unsaved: UnsavedStore = {
    load: async () => structuredClone(left) ?? undefined,
    save: (_, draft) => {
      left = draft && UnsavedDraftSchema.parse(JSON.parse(JSON.stringify(draft)));
    },
  };
  const open = () =>
    createDraft(seed.id, refusing, { next: () => String(++id) }, undefined, unsaved);

  const first = open();
  await first.load();
  await store.apply(
    operationFor(seed, "other", { kind: "edit", report: report("Theirs", "Second") }),
  );
  await first.command({ kind: "edit", report: report("Mine", "Second") });
  first.choose("local");
  await idle(first);
  expect(first.get()).toMatchObject({ pending: true, local: report("Mine", "Second") });
  expect(suggested(first)).toBe("Mine");

  const reloaded = open();
  await reloaded.load();
  await idle(reloaded);
  expect(suggested(reloaded)).toBe("Mine");
  refuses = false;
  expect(await reloaded.stored()).toBe(true);
  expect(left).toBeNull();
  const result = await store.load(seed.id);
  expect(result).toMatchObject({ value: { draft: report("Theirs", "Second") } });
  expect(result.ok && result.value.changes[0]?.groups[0]?.edits[0]?.after).toBe("Mine");
});
