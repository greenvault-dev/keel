import {
  applyDocument,
  createDocument,
  type DocumentOperation,
  operationFor,
  type Report,
} from "@keel-kit/documents";
import { memoryDocumentStore } from "@keel-kit/documents/testing/document-store";
import { memoryResumeStore } from "@keel-kit/documents/testing/resume-store";
import { guardReload } from "@keel-kit/installable/web";
import { expect, it } from "vitest";
import { createDraft } from "../src/draft.ts";
import { visibleReport } from "../src/projection.ts";
import { checkedView, createReading, versionExists } from "../src/resume.ts";

const report = (text: string): Report => ({
  blocks: [{ kind: "paragraph", text, id: "body", marks: [] }],
});
const seed = createDocument({
  id: "report",
  author: "author",
  title: "Output",
  report: report("Initial"),
  revisionId: "first",
});
function ids() {
  let id = 0;
  return { next: () => String(++id) };
}

it("retries a lost acknowledgement with the same operation before later typing", async () => {
  const store = memoryDocumentStore(seed),
    win = new EventTarget();
  const unload = () => win.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  const writes: DocumentOperation[] = [];
  const draft = createDraft(
    seed.id,
    {
      ...store,
      async apply(operation) {
        writes.push(operation);
        const accepted = await store.apply(operation);
        if (writes.length === 1) throw Error("Disconnected");
        return accepted;
      },
    },
    ids(),
    guardReload(win),
  );
  await draft.load();
  const first = draft.command({ kind: "edit", report: report("First") });
  const second = draft.command({ kind: "edit", report: report("Second") });
  expect(await first).toBe(false);
  expect(await second).toBe(false);
  expect(draft.get().state?.draft).toEqual(report("Second"));
  expect(unload()).toBe(false);
  await draft.command({ kind: "edit", report: report("After failure") });
  expect(draft.get().state?.draft).toEqual(report("After failure"));
  const settled = Promise.withResolvers<void>();
  const cancel = draft.subscribe(() => {
    if (!draft.get().pending) settled.resolve();
  });
  draft.retry();
  await settled.promise;
  cancel();
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[2]?.generation).toBe(1);
  expect(draft.get().state?.draft).toEqual(report("After failure"));
  expect(unload()).toBe(true);
});

it("keeps a competing writer's text separate until the author chooses", async () => {
  const store = memoryDocumentStore(seed);
  const draft = createDraft(seed.id, store, ids());
  await draft.load();
  await store.apply(operationFor(seed, "other", { kind: "edit", report: report("Elsewhere") }));
  expect(await draft.command({ kind: "edit", report: report("Here") })).toBe(false);
  expect(draft.get().state?.draft).toEqual(report("Here"));
  expect(draft.get().remote?.draft).toEqual(report("Elsewhere"));
  draft.choose("remote");
  expect(draft.get().state?.draft).toEqual(report("Elsewhere"));
  expect(draft.get().pending).toBe(false);
});

it("maps a saved selection through earlier typing and rejects mismatched versions", () => {
  const edit = applyDocument(
    seed,
    operationFor(seed, "insert", { kind: "edit", report: report("New Initial") }),
  );
  if (!edit.ok) throw Error(edit.error.message);
  const previous = {
    mode: "editing",
    pane: "report",
    generation: 0,
    selection: { id: "body", from: 0, to: 7 },
  } as const;
  const { view, moved } = checkedView(previous, edit.value);
  expect(moved).toBe(false);
  expect(view.selection).toEqual({ id: "body", from: 4, to: 11 });
  for (const version of [
    { revisionId: "missing" },
    { revisionId: "first", approvedId: "missing" },
  ]) {
    expect(versionExists(seed, version.revisionId, version.approvedId)).toBe(false);
    expect(checkedView({ ...previous, ...version }, seed).view).toEqual({
      ...previous,
      ...version,
    });
  }
});
it("compares the author's suggestion and retains the other draft on retry", async () => {
  const store = memoryDocumentStore(seed),
    draft = createDraft(seed.id, store, ids());
  await draft.load();
  await store.apply(operationFor(seed, "other", { kind: "edit", report: report("Theirs") }));
  expect(
    await draft.command({ kind: "suggest", id: "mine", title: "Shorter", report: report("Mine") }),
  ).toBe(false);
  expect(draft.get().remote?.draft).toEqual(report("Theirs"));
  expect(draft.get().local).toEqual(report("Mine"));
  const settled = Promise.withResolvers<void>();
  const cancel = draft.subscribe(() => {
    if (!draft.get().pending && draft.get().state?.changes.length) settled.resolve();
  });
  draft.choose("local");
  await settled.promise;
  cancel();
  const result = await store.load(seed.id);
  if (!result.ok) throw result.error;
  expect(result.value.draft).toEqual(report("Theirs"));
  expect(visibleReport(result.value, { mode: "reviewing", pane: "report" })).toEqual(
    report("Mine"),
  );
});
it("keeps local input editable after rejected mappings and retries the corrected checkpoint", async () => {
  const draft = createDraft(seed.id, memoryDocumentStore(seed), ids());
  await draft.load();
  expect(
    await draft.command({
      kind: "edit",
      report: report("First"),
      mappings: [{ id: "unknown", range: null }],
    }),
  ).toBe(false);
  expect(draft.get().rejectedInput).toEqual(report("First"));
  await draft.command({ kind: "edit", report: report("First and second") });
  const settled = Promise.withResolvers<void>();
  const cancel = draft.subscribe(() => {
    if (!draft.get().pending) settled.resolve();
  });
  draft.retry();
  await settled.promise;
  cancel();
  expect(draft.get().state?.draft).toEqual(report("First and second"));
});
it.each(["accept", "reject"] as const)(
  "keeps reviewing mode after %s and reopening",
  async (kind) => {
    const draft = createDraft(seed.id, memoryDocumentStore(seed), ids());
    const store = memoryResumeStore(),
      key = { documentId: seed.id, taskId: null, revisionId: null };
    const reading = createReading(store, key);
    await draft.load();
    reading.update({ mode: "reviewing", pane: "report" });
    expect(
      await draft.command({
        kind: "suggest",
        id: "mine",
        title: "Shorter",
        report: report("Mine"),
      }),
    ).toBe(true);
    expect(await draft.command({ kind, groupId: "mine-edit" })).toBe(true);
    const reopened = createReading(store, key);
    await reopened.load();
    expect(checkedView(reopened.get()!, draft.get().state!).view.mode).toBe("reviewing");
  },
);
it("keeps a concurrent suggestion when the author saves a competing suggestion", async () => {
  const store = memoryDocumentStore(seed),
    draft = createDraft(seed.id, store, ids());
  await draft.load();
  const theirs = {
    kind: "suggest",
    id: "other",
    title: "Reword",
    report: report("Theirs"),
  } as const;
  await store.apply(operationFor(seed, "elsewhere", theirs));
  await draft.command({ ...theirs, id: "mine", report: report("Mine") });
  const settled = Promise.withResolvers<void>();
  const cancel = draft.subscribe(() => {
    if (!draft.get().pending && draft.get().state?.changes.length === 2) settled.resolve();
  });
  draft.choose("local");
  await settled.promise;
  cancel();
  const result = await store.load(seed.id);
  if (!result.ok) throw result.error;
  expect(result.value.draft).toEqual(seed.draft);
  expect(visibleReport(result.value, { mode: "reviewing", pane: "report" })).toEqual(
    report("Theirs"),
  );
  expect(result.value.changes[1]?.groups[0]?.edits[0]?.after).toBe("Mine");
});
