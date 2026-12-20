import { type Contract, defineContract, runContract, type TestApi } from "@keel-kit/contract-kit";
import { ok } from "@keel-kit/result";
import type { DocumentState, DocumentStore } from "./model.ts";
import { createDocument, operationFor } from "./operations.ts";
import type { ResumeKey, ResumeStore } from "./resume.ts";
import type { Library, OriginQuery, OriginResolver, TaskIndex } from "./tasks.ts";

function documentFixture() {
  return createDocument({
    id: "report",
    author: "author",
    title: "Output",
    revisionId: "first",
    report: { blocks: [{ kind: "paragraph", text: "Original", id: "body", marks: [] }] },
  });
}
export const documentStoreContract: Contract<DocumentStore> = defineContract<DocumentStore>(
  "document-store",
  [
    {
      name: "records an operation once and returns its original outcome on retry",
      async run(store, c) {
        const initial = documentFixture();
        c.equal(await store.load(initial.id), ok(initial));
        const write = operationFor(initial, "one", { kind: "save", revisionId: "second" });
        const result = await store.apply(write);
        c.equal(result.ok, true);
        if (!result.ok) return;
        c.equal(result.value.head, "second");
        const stale = await store.apply({
          ...write,
          id: "stale",
          command: { kind: "save", revisionId: "third" },
        });
        c.equal(stale.ok ? null : stale.error.kind, "conflict");
        const current = await store.apply(
          operationFor(result.value, "two", { kind: "save", revisionId: "third" }),
        );
        c.equal(current.ok, true);
        c.equal(await store.apply(write), result);
        const reused = await store.apply({
          ...write,
          command: { kind: "save", revisionId: "other" },
        });
        c.equal(reused.ok, false);
        c.equal(await store.load(initial.id), current);
      },
    },
    {
      name: "rejects a stale generation under an unchanged saved head",
      async run(store, c) {
        const initial = documentFixture();
        const current = await store.apply(
          operationFor(initial, "one", {
            kind: "edit",
            report: { blocks: [{ kind: "paragraph", id: "body", text: "Draft", marks: [] }] },
          }),
        );
        c.equal(current.ok, true);
        const stale = await store.apply(
          operationFor(initial, "two", { kind: "save", revisionId: "second" }),
        );
        c.equal(stale.ok ? null : stale.error.kind, "conflict");
        c.equal(await store.load(initial.id), current);
      },
    },
  ],
);
export function describeDocumentStoreConformance(
  make: (seed: DocumentState) => DocumentStore | Promise<DocumentStore>,
  api: TestApi,
): void {
  runContract(documentStoreContract, () => make(documentFixture()), api);
}

export const resumeStoreContract: Contract<ResumeStore> = defineContract<ResumeStore>(
  "resume-store",
  [
    {
      name: "isolates a draft view from a task, revision and standalone entry",
      async run(store, c) {
        const key: ResumeKey = { taskId: "a", documentId: "report", revisionId: null };
        c.equal(await store.load(key), ok(null));
        const view = {
          pane: "report",
          mode: "reviewing",
          selection: { id: "body", from: 0, to: 0 },
        } as const;
        c.equal(await store.save(key, view), ok());
        c.equal(await store.load({ ...key, taskId: null }), ok(null));
        c.equal(await store.load({ ...key, taskId: "b" }), ok(null));
        c.equal(await store.load({ ...key, revisionId: "first" }), ok(null));
        c.equal(await store.load(key), ok(view));
      },
    },
  ],
);
export function describeResumeStoreConformance(
  make: () => ResumeStore | Promise<ResumeStore>,
  api: TestApi,
): void {
  runContract(resumeStoreContract, make, api);
}

function libraryFixture(): Library {
  return {
    tasks: ["a", "b"].map((id) => ({ id, title: id, sessionKey: id, documentIds: ["report"] })),
    documents: [{ id: "report", title: "Output", head: "first", revisionNumber: 1, pending: 0 }],
  };
}
export const taskIndexContract: Contract<TaskIndex> = defineContract<TaskIndex>("task-index", [
  {
    name: "lists a shared document once across two tasks",
    async run(index, c) {
      c.equal(await index.list(), ok(libraryFixture()));
    },
  },
]);
export function describeTaskIndexConformance(
  make: (seed: Library) => TaskIndex | Promise<TaskIndex>,
  api: TestApi,
): void {
  runContract(taskIndexContract, () => make(libraryFixture()), api);
}

type Link = OriginQuery & { text: string };
function linkFixture(): Link {
  return {
    documentId: "report",
    revisionId: "first",
    origin: { sessionKey: "a", turnId: "start", itemId: "request" },
    text: "Write the report.",
  };
}
export const originResolverContract: Contract<OriginResolver> = defineContract<OriginResolver>(
  "origin-resolver",
  [
    {
      name: "matches the entire origin tuple, document and revision",
      async run(resolver, c) {
        const { text, ...query } = linkFixture();
        c.equal(await resolver.resolve(query), ok({ origin: query.origin, text }));
        for (const other of [
          { ...query, documentId: "other" },
          { ...query, revisionId: "other" },
          ...["sessionKey", "turnId", "itemId"].map((k) => ({
            ...query,
            origin: { ...query.origin, [k]: "other" },
          })),
        ]) {
          const result = await resolver.resolve(other);
          c.equal(result.ok ? null : result.error.kind, "unavailable");
        }
      },
    },
  ],
);
export function describeOriginResolverConformance(
  make: (seed: Link[]) => OriginResolver | Promise<OriginResolver>,
  api: TestApi,
): void {
  runContract(originResolverContract, () => make([linkFixture()]), api);
}
