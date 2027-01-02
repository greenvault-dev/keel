import { conflicts, type DocumentCommand, operationFor, workbookEdit } from "@keel-kit/documents";
import { memoryDatabase } from "@keel-kit/sqlite-kit/testing/database";
import { expect, it } from "vitest";
import { TraceSnapshotSchema } from "../src/protocol.ts";
import { connectSessions } from "../src/server-sessions.ts";
import { createRepository } from "../src/server-store.ts";
import { readTrace, traceStatus, updateLinks } from "../src/trace-server.ts";

it("pins a copy, checks a linked refresh again and protects approved and inaccessible work", async () => {
  const db = memoryDatabase([]);
  const repo = createRepository(db, "author");
  const host = await connectSessions(repo);
  function current(id: string) {
    const state = repo.current(id);
    if (!state) throw Error(id);
    return state;
  }
  const book = () => current("workbook");
  const report = () => current("shift");
  const basis = () => ({
    sourceGeneration: book().generation,
    reportGeneration: report().generation,
  });
  function change(command: DocumentCommand) {
    const result = repo.apply(operationFor(book(), command.kind, command));
    if (!result.ok) throw Error(result.error.message);
  }
  async function inspect(documentId: string) {
    const response = await readTrace(repo, host.resolve, documentId, "C2:C4");
    if (!response.ok) throw Error(response.error.message);
    return TraceSnapshotSchema.parse(response.value).trace;
  }
  try {
    const approved = report().approved;
    const initial = book().head;
    const insert = {
      kind: "insert",
      range: "C2:C4",
      mode: "copy",
      operationId: "copy",
      ...basis(),
    } as const;
    expect(updateLinks(repo, insert).ok).toBe(true);
    const copy = repo.present({
      op: "present",
      documentId: "shift",
      revisionId: report().head,
      operationId: "slides",
    });
    if (!copy.ok) throw Error(copy.error.message);
    expect(updateLinks(repo, { ...insert, ...basis(), mode: "link", operationId: "link" }).ok).toBe(
      true,
    );
    const next = workbookEdit(book().draft, { C4: "145" });
    if (!next) throw Error("Invalid cell");
    change({ kind: "edit", report: next });
    expect((await inspect("shift")).problem).toBe("save");
    change({ kind: "save", revisionId: "corrected" });
    expect(await inspect(copy.value.id)).toMatchObject({
      mode: "copy",
      targets: [],
      calculations: [],
    });
    const trace = await inspect("shift");
    expect(trace.sources.some((s) => s.request?.includes("Make a workbook"))).toBe(true);
    expect(trace.calculations.map((c) => c.address)).toContain("C5");
    const target = trace.targets[0];
    if (!target) throw Error("Missing destination");
    const action = {
      kind: "refresh",
      documentId: target.documentId,
      generation: target.generation,
      ids: target.places.map((p) => p.id),
      operationId: "refresh",
      ...basis(),
    } as const;
    expect(updateLinks(repo, { ...action, ids: [...action.ids, "unknown"] }).ok).toBe(false);
    repo.put("grant", "author", { readonly: true, hideSource: false });
    expect(updateLinks(repo, action).ok).toBe(false);
    repo.put("grant", "author", { readonly: false, hideSource: true });
    expect(traceStatus(repo)).toEqual([]);
    expect(await inspect("shift")).toEqual({
      problem: "unavailable",
      targets: [],
      sources: [],
      calculations: [],
    });
    expect(updateLinks(repo, action).ok).toBe(false);
    repo.put("grant", "author", { readonly: false, hideSource: false });
    expect(updateLinks(repo, action).ok).toBe(true);
    expect(updateLinks(repo, action).ok).toBe(true);
    expect((await inspect("shift")).targets[0]?.places).toEqual([]);
    expect(conflicts(report())).toEqual([]);
    change({
      kind: "restore",
      revisionId: initial,
      replaceDraft: true,
      recoveryRevisionId: "recovery",
    });
    expect((await inspect("shift")).targets[0]?.places.some((p) => p.after.includes("440"))).toBe(
      true,
    );
    expect(
      updateLinks(repo, {
        ...action,
        operationId: "stale",
        generation: report().generation,
        reportGeneration: report().generation,
      }).ok,
    ).toBe(false);
    expect(report().approved).toEqual(approved);
  } finally {
    await host.close();
    db.close();
  }
});
