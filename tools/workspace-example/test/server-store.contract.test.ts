import type { DatabaseSync } from "node:sqlite";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { createDocument } from "@keel-kit/documents";
import {
  describeDocumentStoreConformance,
  describeResumeStoreConformance,
  describeTaskIndexConformance,
} from "@keel-kit/documents/testing";
import { ok } from "@keel-kit/result";
import { memoryDatabase } from "@keel-kit/sqlite-kit/testing/database";
import { afterEach, expect, it } from "vitest";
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
    repo.put("grant", "author", { readonly: false, hideSource: true });
    expect(await host.resolve(query)).toEqual(missing);
    expect(await repo.documents.load(state.id)).toEqual(ok(state));
  } finally {
    await host.close();
  }
});
