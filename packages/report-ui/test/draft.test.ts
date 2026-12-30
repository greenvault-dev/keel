import {
  applyDocument,
  createDocument,
  type DocumentOperation,
  operationFor,
  proposeEdit,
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

it("stores what waits once the document is heard of again, and says whether everything is stored", async () => {
  const store = memoryDocumentStore(seed);
  let online = false;
  const draft = createDraft(
    seed.id,
    {
      ...store,
      async apply(operation) {
        if (!online) throw Error("Disconnected");
        return store.apply(operation);
      },
    },
    ids(),
  );
  await draft.load();
  expect(await draft.stored()).toBe(true);
  expect(await draft.command({ kind: "edit", report: report("Offline") })).toBe(false);
  expect(await draft.stored()).toBe(false);
  expect(draft.get()).toMatchObject({ pending: true, failure: "offline" });
  online = true;
  await draft.load();
  expect(await draft.stored()).toBe(true);
  expect(await store.load(seed.id)).toMatchObject({ value: { draft: report("Offline") } });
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
  const replaced = applyDocument(
    seed,
    operationFor(seed, "replace", { kind: "edit", report: report("Other") }),
  );
  if (!replaced.ok) throw Error(replaced.error.message);
  const selection = { id: "body", from: 0, to: 0 };
  expect(checkedView(previous, replaced.value)).toMatchObject({
    view: { selection },
    moved: false,
  });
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
const two = (first: string, second: string): Report => ({
  blocks: [
    { kind: "paragraph", text: first, id: "body", marks: [] },
    { kind: "paragraph", text: second, id: "end", marks: [] },
  ],
});
/** A document with one open change and a store that waits before it stores a decision. */
async function deciding() {
  const start = createDocument({
    id: "two",
    author: "author",
    title: "Output",
    report: two("Initial", "End"),
    revisionId: "first",
  });
  const store = memoryDocumentStore(start);
  const change = proposeEdit(start, "change", "Reword", two("Reworded", "End"));
  await store.apply(operationFor(start, "propose", { kind: "propose", change }));
  const gate = Promise.withResolvers<void>();
  const draft = createDraft(
    start.id,
    {
      ...store,
      async apply(operation) {
        if (operation.command.kind === "accept") await gate.promise;
        return store.apply(operation);
      },
    },
    ids(),
  );
  await draft.load();
  const stored = async () => {
    const result = await store.load(start.id);
    if (!result.ok) throw result.error;
    return result.value;
  };
  const groupId = change.groups[0]!.id;
  return { store, draft, gate, stored, groupId };
}
it("applies text typed during a decision after it", async () => {
  const { draft, gate, stored, groupId } = await deciding();
  const decision = draft.command({ kind: "accept", groupId });
  const typed = draft.command({ kind: "edit", report: two("Initial", "End, typed") });
  expect(draft.get().state?.draft).toEqual(two("Initial", "End, typed"));
  expect(draft.get().deciding).toBe(true);
  gate.resolve();
  expect(await decision).toBe(true);
  expect(await typed).toBe(true);
  expect((await stored()).draft).toEqual(two("Reworded", "End, typed"));
  expect(draft.get().state?.draft).toEqual(two("Reworded", "End, typed"));
});
it("compares text typed during a decision only when both changed the same place", async () => {
  const { draft, gate, stored, groupId } = await deciding();
  const decision = draft.command({ kind: "accept", groupId });
  const typed = draft.command({ kind: "edit", report: two("Mine", "End") });
  gate.resolve();
  expect(await decision).toBe(true);
  expect(await typed).toBe(false);
  expect(draft.get().local).toEqual(two("Mine", "End"));
  expect(draft.get().remote?.draft).toEqual(two("Reworded", "End"));
  expect((await stored()).draft).toEqual(two("Reworded", "End"));
});
it("stores text typed behind a decision that another writer made impossible", async () => {
  const { store, draft, gate, stored, groupId } = await deciding();
  const decision = draft.command({ kind: "accept", groupId });
  const typed = draft.command({ kind: "edit", report: two("Initial", "End, typed") });
  await store.apply(operationFor(await stored(), "other", { kind: "reject", groupId }));
  gate.resolve();
  expect(await decision).toBe(false);
  expect(await typed).toBe(true);
  expect((await stored()).draft).toEqual(two("Initial", "End, typed"));
  expect(draft.get().failure).toBeUndefined();
});

it("saves the text of both writers when they changed different places", async () => {
  const { store, draft, stored } = await deciding();
  await store.apply(
    operationFor(await stored(), "other", { kind: "edit", report: two("Theirs", "End") }),
  );
  const typed = draft.command({ kind: "edit", report: two("Initial", "End, typed") });
  const saved = draft.command({ kind: "save", revisionId: "second" });
  const later = draft.command({ kind: "edit", report: two("Initial", "End, typed twice") });
  expect(await Promise.all([typed, saved, later])).toEqual([true, true, true]);
  const { revisions, draft: text } = await stored();
  expect(revisions.at(-1)?.report).toEqual(two("Theirs", "End, typed"));
  expect(text).toEqual(two("Theirs", "End, typed twice"));
  expect(draft.get()).toMatchObject({ pending: false, updated: true, state: { draft: text } });
});

it("sends the author's typing again on top of an edit the assistant made meanwhile", async () => {
  const { store, draft, stored } = await deciding();
  const base = await stored();
  const change = proposeEdit(base, "direct", "Shorten the end", two("Initial", "Fin"));
  const applied = await store.apply(operationFor(base, "assistant", { kind: "apply", change }));
  expect(applied.ok).toBe(true);
  const typed = draft.command({ kind: "edit", report: two("Initial, typed", "End") });
  const later = draft.command({ kind: "edit", report: two("Initial, typed twice", "End") });
  expect(await Promise.all([typed, later])).toEqual([true, true]);
  const { draft: text, changes } = await stored();
  expect(text).toEqual(two("Initial, typed twice", "Fin"));
  expect(changes.at(-1)?.groups[0]?.status).toBe("accepted");
  expect(draft.get()).toMatchObject({ pending: false, state: { draft: text } });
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
it("goes on with a suggestion that was emptied while the store is slow", async () => {
  const store = memoryDocumentStore(seed);
  let gate = Promise.resolve();
  const slow: typeof store = {
    ...store,
    apply: (operation) => gate.then(() => store.apply(operation)),
  };
  const draft = createDraft(seed.id, slow, ids());
  await draft.load();
  const suggest = (id: string, text: string) =>
    draft.command({ kind: "suggest", id, title: "Mine", report: report(text) });
  await suggest("a", "Initial idea");
  const open = Promise.withResolvers<void>();
  gate = open.promise;
  void suggest("a", "Initial ideas");
  void suggest("a", "Initial");
  // With nothing suggested any more the editor starts another one.
  const last = suggest("b", "Initial plan");
  expect(draft.get().failure).toBeUndefined();
  open.resolve();
  expect(await last).toBe(true);
  const { state } = draft.get();
  expect(state && visibleReport(state, { pane: "report", mode: "reviewing" })).toEqual(
    report("Initial plan"),
  );
  expect(state?.changes).toHaveLength(1);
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
