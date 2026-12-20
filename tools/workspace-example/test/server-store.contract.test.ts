import type { DatabaseSync } from "node:sqlite";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { createDocument, createDocumentDelta, operationFor } from "@keel-kit/documents";
import {
  describeDocumentStoreConformance,
  describeResumeStoreConformance,
  describeTaskIndexConformance,
} from "@keel-kit/documents/testing";
import { ok } from "@keel-kit/result";
import { memoryDatabase } from "@keel-kit/sqlite-kit/testing/database";
import { afterEach, expect, it } from "vitest";
import { checkpointBase } from "../src/protocol.ts";
import { connectSessions } from "../src/server-sessions.ts";
import { createRepository } from "../src/server-store.ts";

const connections: DatabaseSync[] = [];
function repository() {
  const db = memoryDatabase([]);
  connections.push(db);
  return createRepository(db, "author");
}
afterEach(() => {
  for (const connection of connections.splice(0)) connection.close();
});

describeDocumentStoreConformance((state) => {
  const repo = repository();
  repo.insert({ state, task: { id: "a", title: "a", sessionKey: "a", documentIds: [state.id] } });
  return repo.documents;
}, vitestApi);

function sharedReport() {
  const repo = repository();
  const state = createDocument({
    id: "report",
    title: "Output",
    author: "author",
    revisionId: "first",
    report: { blocks: [{ kind: "paragraph", text: "", id: "body", marks: [] }] },
  });
  for (const id of ["a", "b"])
    repo.insert({ state, task: { id, title: id, sessionKey: id, documentIds: [state.id] } });
  return repo;
}
describeResumeStoreConformance(() => {
  const repo = sharedReport();
  return {
    async load(key) {
      return repo.resume(key);
    },
    async save(key, state) {
      return repo.resume(key, state);
    },
  };
}, vitestApi);
describeTaskIndexConformance(() => {
  const repo = sharedReport();
  return {
    async list() {
      return ok(repo.library());
    },
  };
}, vitestApi);

it("renames a library entry without modifying the report and checks access again", () => {
  const repo = sharedReport();
  const original = repo.current("report");
  const change = {
    op: "rename",
    target: "document",
    id: "report",
    title: "Annual output",
  } as const;
  expect(repo.rename(change).ok).toBe(true);
  expect(repo.library().documents[0]?.title).toBe("Annual output");
  expect(repo.current("report")).toEqual(original);
  repo.put("grant", "author", { readonly: true, hideSource: false });
  expect(repo.rename({ ...change, title: "Rejected" }).ok).toBe(false);
  expect(repo.library().documents[0]?.title).toBe("Annual output");
});

it("links the correct prompt and handles unavailable source history independently of the report", async () => {
  const repo = repository();
  const host = await connectSessions(repo);
  try {
    const state = repo.current("shift");
    const origin = state?.changes[0]?.origin;
    if (!state || !origin) throw new Error("Missing example correction");
    const query = { documentId: state.id, revisionId: state.head, origin };
    const source = await host.resolve(query);
    expect(source.ok && source.value.text).toContain("Gold");
    const missing = await host.resolve({ ...query, origin: { ...origin, turnId: "other" } });
    expect(missing.ok ? null : missing.error.kind).toBe("unavailable");
    expect(await host.resolve({ ...query, documentId: "plan" })).toEqual(missing);
    const saved = repo.apply(operationFor(state, "manual", { kind: "save", revisionId: "second" }));
    if (!saved.ok) throw Error(saved.error.message);
    expect(await host.resolve({ ...query, revisionId: "second" })).toEqual(missing);
    expect(await host.resolve(query)).toEqual(source);
    repo.put("grant", "author", { readonly: false, hideSource: true });
    expect(await host.resolve(query)).toEqual(missing);
    expect(await repo.documents.load(state.id)).toEqual(saved);
  } finally {
    await host.close();
  }
});

it("replays compact edits once and retains failed IDs across repository restarts", () => {
  const repo = sharedReport();
  const state = repo.current("report");
  if (!state) throw Error("Missing draft");
  const report = { blocks: [{ kind: "paragraph" as const, id: "body", text: "A", marks: [] }] };
  const { command, ...identity } = operationFor(state, "type", { kind: "edit", report });
  const checkpoint = { ...identity, delta: createDocumentDelta(checkpointBase(state), command) };
  const result = repo.apply(checkpoint);
  if (!result.ok) throw Error(result.error.message);
  expect(result.value.draft).toEqual(report);
  const stale = { ...checkpoint, id: "expired" };
  const failed = repo.apply(stale);
  expect(failed.ok ? null : failed.error.kind).toBe("conflict");
  const reopened = createRepository(repo.db, "author");
  const save = operationFor(result.value, "save", { kind: "save", revisionId: "second" });
  expect(reopened.apply({ ...save, id: stale.id })).toMatchObject({
    ok: false,
    error: { kind: "invalid" },
  });
  expect(reopened.apply(save).ok).toBe(true);
  expect(reopened.apply(stale)).toEqual(failed);
  expect(reopened.apply(checkpoint)).toEqual(result);
  reopened.put("grant", "author", { readonly: true, hideSource: false });
  expect(reopened.apply(checkpoint)).toMatchObject({ ok: false, error: { kind: "forbidden" } });
});
