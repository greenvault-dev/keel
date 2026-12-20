import {
  applyDocument,
  createDocument,
  DocumentFailures,
  type DocumentOperation,
  operationFor,
  type Report,
} from "@keel-kit/documents";
import { memoryDocumentStore } from "@keel-kit/documents/testing/document-store";
import { createReloadHolds } from "@keel-kit/installable";
import { err } from "@keel-kit/result";
import { expect, it } from "vitest";
import { createDraft } from "../src/draft.ts";
import { checkedView, versionExists } from "../src/resume.ts";
import { resolveRoute, target } from "../src/routes.ts";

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

it("does not substitute another task or document for an inaccessible deep link", () => {
  const library = {
    tasks: [{ id: "task", title: "Output", sessionKey: "thread", documentIds: ["report"] }],
    documents: [seed],
  };
  const link = { taskId: "task", documentId: "report", revisionId: "first" };
  expect(resolveRoute(target(link), library, null)).toEqual(link);
  expect(resolveRoute(target({ ...link, taskId: "missing" }), library, null)).toBeUndefined();
  expect(resolveRoute(target({ ...link, documentId: "other" }), library, null)).toBeUndefined();
  const standalone = { ...link, taskId: null };
  expect(resolveRoute(target(standalone), library, null)).toEqual(standalone);
});

it("retries a lost acknowledgement with the same operation before later typing", async () => {
  const store = memoryDocumentStore(seed),
    holds = createReloadHolds();
  const writes: DocumentOperation[] = [];
  const draft = createDraft(
    seed.id,
    {
      ...store,
      async apply(operation) {
        writes.push(operation);
        const accepted = await store.apply(operation);
        return writes.length === 1
          ? err(DocumentFailures.make("offline", "Disconnected"))
          : accepted;
      },
    },
    ids(),
    holds,
  );
  await draft.load();
  const first = draft.command({ kind: "edit", report: report("First") });
  const second = draft.command({ kind: "edit", report: report("Second") });
  expect(await first).toBe(false);
  expect(await second).toBe(false);
  expect(draft.get().state?.draft).toEqual(report("Second"));
  expect(holds.reasons()).toHaveLength(1);
  const settled = Promise.withResolvers<void>();
  const cancel = draft.subscribe(() => {
    if (!draft.get().pending) settled.resolve();
  });
  draft.retry();
  await settled.promise;
  cancel();
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[2]?.generation).toBe(1);
  expect(draft.get().state?.draft).toEqual(report("Second"));
  expect(holds.reasons()).toEqual([]);
});

it("keeps a competing writer's text separate until the author chooses", async () => {
  const store = memoryDocumentStore(seed);
  const draft = createDraft(seed.id, store, ids(), createReloadHolds());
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
