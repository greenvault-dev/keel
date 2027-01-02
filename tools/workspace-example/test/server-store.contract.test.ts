import type { DatabaseSync } from "node:sqlite";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import {
  claimValues,
  conflicts,
  contentAt,
  createDocument,
  createDocumentDelta,
  type DocumentCommand,
  makePresentation,
  operationFor,
  presentationOf,
} from "@keel-kit/documents";
import {
  describeDocumentStoreConformance,
  describeResumeStoreConformance,
  describeTaskIndexConformance,
} from "@keel-kit/documents/testing";
import { ok } from "@keel-kit/result";
import { memoryDatabase } from "@keel-kit/sqlite-kit/testing/database";
import { afterEach, expect, it } from "vitest";
import { changeSet } from "../src/assistant.ts";
import { fixtures } from "../src/fixture.ts";
import { automaticAnswer } from "../src/look.ts";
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
    report: { blocks: [{ kind: "paragraph", text: "Count", id: "body", marks: [] }] },
  });
  // The library lists the newest first.
  for (const id of ["b", "a"])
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

it("creates one presentation from the named saved revision across retries and rechecks access", () => {
  const repo = repository();
  const [original] = fixtures();
  if (!original) throw Error("Missing shift report");
  const { state } = original;
  const report = structuredClone(state.draft);
  const gold = contentAt(report, "Gold-value");
  if (!gold) throw Error("Missing team output");
  gold.text = "200";
  repo.insert({ task: original.task, state: { ...state, draft: report } });
  const request = {
    op: "present",
    documentId: state.id,
    revisionId: state.head,
    operationId: "create",
  } as const;
  const made = repo.present(request);
  if (!made.ok) throw Error(made.error.message);
  const reopened = createRepository(repo.db, "author");
  expect(reopened.present(request)).toEqual(made);
  expect(reopened.library().tasks).toHaveLength(2);
  const saved = reopened.current(made.value.id);
  const deck = saved && presentationOf(saved.draft);
  expect(deck?.source).toEqual({
    documentId: state.id,
    revisionId: state.head,
    title: state.title,
  });
  expect(deck?.slides.map(({ title }) => title)).toEqual([
    "440 units in one shift",
    "Gold led the shift",
    "Keep 60 units in reserve",
  ]);
  if (!saved || !deck?.source) throw Error("Missing presentation source");
  const relinked = makePresentation({ ...deck, source: { ...deck.source, revisionId: "draft" } });
  expect(reopened.apply(operationFor(saved, "relink", { kind: "edit", report: relinked })).ok).toBe(
    false,
  );
  expect(reopened.current(state.id)?.draft).toEqual(report);
  expect(reopened.present({ ...request, operationId: "missing", revisionId: "draft" }).ok).toBe(
    false,
  );
  reopened.put("grant", "author", { readonly: true, hideSource: false });
  expect(reopened.present(request).ok).toBe(false);
});

it("links the correct prompt and handles unavailable source history independently of the report", async () => {
  const repo = repository();
  const host = await connectSessions(repo);
  try {
    const state = repo.current("plan");
    const origin = state?.changes.at(-1)?.origin;
    if (!state || !origin) throw new Error("Missing example correction");
    const query = { documentId: state.id, revisionId: state.head, origin };
    const source = await host.resolve(query);
    expect(source.ok && source.value.text).toContain("395");
    const missing = await host.resolve({ ...query, origin: { ...origin, turnId: "other" } });
    expect(missing.ok ? null : missing.error.kind).toBe("unavailable");
    expect(await host.resolve({ ...query, documentId: "shift" })).toEqual(missing);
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

it("tells every tab which draft moved on, whoever wrote it", () => {
  const repo = sharedReport();
  const state = repo.current("report");
  if (!state) throw Error("Missing draft");
  const report = { blocks: [{ kind: "paragraph" as const, id: "body", text: "A", marks: [] }] };
  const { generation } = state;
  expect(repo.status().generations).toEqual({ report: generation });
  expect(repo.apply(operationFor(state, "type", { kind: "edit", report })).ok).toBe(true);
  expect(repo.status().generations).toEqual({ report: generation + 1 });
});

it("lists a new report as a saved document once a revision has text", () => {
  const repo = sharedReport();
  const task = repo.create("Weekly output");
  if (!task.ok) throw Error(task.error.message);
  const [id = ""] = task.value.documentIds;
  const listed = () => repo.library().documents.find((item) => item.id === id)?.revisionNumber;
  expect(repo.library().tasks[0]).toEqual(task.value);
  expect(listed()).toBeUndefined();
  const state = repo.current(id);
  if (!state) throw Error("Missing draft");
  const report = { blocks: [{ kind: "paragraph" as const, id: "a", text: "A", marks: [] }] };
  const edited = repo.apply(operationFor(state, "type", { kind: "edit", report }));
  if (!edited.ok) throw Error(edited.error.message);
  expect(listed()).toBeUndefined();
  repo.apply(operationFor(edited.value, "save", { kind: "save", revisionId: "own" }));
  expect(listed()).toBe(1);
});

it("names a new task after its first request, and keeps a name that a person gave", () => {
  const repo = sharedReport();
  const make = () => {
    const task = repo.create("New task");
    if (!task.ok) throw Error(task.error.message);
    return task.value;
  };
  const titleOf = (id: string) => repo.library().tasks.find((task) => task.id === id)?.title;
  const first = make();
  // Nobody has used it, so a second press opens it again.
  expect(make()).toEqual(first);
  repo.nameAfter(first.sessionKey, "Write a first draft for the night shift: Red 90, Blue 110");
  expect(titleOf(first.id)).toBe("Write a first draft for the night shift");
  repo.nameAfter(first.sessionKey, "Add a note");
  expect(titleOf(first.id)).toBe("Write a first draft for the night shift");
  const second = make();
  expect(second.id).not.toBe(first.id);
  repo.rename({ op: "rename", target: "task", id: second.id, title: "Night shift" });
  repo.nameAfter(second.sessionKey, "Write a first draft");
  expect(titleOf(second.id)).toBe("Night shift");
});

const write = (text: string): DocumentCommand => ({
  kind: "edit",
  report: { blocks: [{ kind: "paragraph", id: "body", text, marks: [] }] },
});
it("lists the approved version, or else the last that somebody saved", () => {
  const repo = sharedReport();
  const run = (id: string, command: DocumentCommand) => {
    const state = repo.current("report");
    if (!state) throw Error("Missing draft");
    const result = repo.apply(operationFor(state, id, command));
    if (!result.ok) throw Error(result.error.message);
    return result.value;
  };
  const listed = () => repo.library().documents[0]?.head;
  run("a", write("A"));
  run("save", { kind: "save", revisionId: "own" });
  run("b", write("B"));
  const { head } = run("back", {
    kind: "restore",
    revisionId: "own",
    replaceDraft: true,
    recoveryRevisionId: "kept",
  });
  expect(listed()).toBe("own");
  expect(head).not.toBe("own");
  run("c", write("C"));
  run("later", { kind: "save", revisionId: "later" });
  expect(listed()).toBe("later");
  expect(repo.library().documents[0]).not.toHaveProperty("approved");
  run("approve", { kind: "approve", revisionId: "own", copyId: "copy" });
  expect(listed()).toBe("own");
  expect(repo.library().documents[0]).toMatchObject({ approved: true });
});

const reserve = (n: number) => `Keep ${n} units of capacity in reserve.`;
const used = (share: number) => `The shift used ${share}% of planned capacity.`;
function shift() {
  const repo = repository();
  for (const seed of fixtures()) repo.insert(seed);
  return {
    repo,
    leave(this: void, documentId: string, place: string) {
      const state = repo.current(documentId);
      if (!state) throw Error("Missing draft");
      const answer = automaticAnswer(state, place);
      if (!answer) return claimValues(state, conflicts(state));
      const next = repo.apply(operationFor(state, String(state.generation), answer));
      if (!next.ok) throw Error("Not applied");
      return claimValues(next.value, conflicts(next.value));
    },
    /** Types these texts in one step and returns the places that the report then asks about. */
    type: (documentId: string, texts: Record<string, string>) => {
      const state = repo.current(documentId);
      const report = structuredClone(state?.draft);
      if (!state || !report) throw Error("Missing draft");
      for (const [place, text] of Object.entries(texts))
        Object.assign(contentAt(report, place) ?? {}, { text });
      const id = String(state.generation);
      const next = repo.apply(operationFor(state, id, { kind: "edit", report }));
      if (!next.ok) throw Error("Not applied");
      expect(next.value.generation).toBe(state.generation + 1);
      return claimValues(next.value, conflicts(next.value));
    },
  };
}
it("asks about each place that does not fit the figures, also after somebody corrected it", () => {
  const { type, leave } = shift();
  // The other sentence names the leader, who is still the same.
  expect(type("shift", { "Red-value": "135" })).toEqual(["440", reserve(60)]);
  expect(type("shift", { "Total-value": "455" })).toEqual([reserve(60)]);
  expect(type("shift", { recommendation: reserve(45) })).toEqual([reserve(45)]);
  expect(type("shift", { recommendation: reserve(455) })).toEqual([reserve(455)]);
  expect(leave("shift", "recommendation")).toEqual([reserve(455)]);
  type("shift", { recommendation: reserve(45) });
  expect(leave("shift", "recommendation")).toEqual([]);
  expect(type("shift", { "Red-value": "145" })).toEqual(["455", reserve(45)]);
  expect(type("shift", { "Red-value": "135" })).toEqual([]);
  // One that is right is settled by itself, beside one that is not.
  expect(type("shift", { "Blue-value": "140", "Total-value": "445" })).toEqual([reserve(45)]);
});
it("asks about the sentences of the capacity note", () => {
  const { type, leave } = shift();
  expect(type("plan", { "Produced-value": "400" })).toEqual([used(88), reserve(60)]);
  expect(type("plan", { usage: used(80) })).toEqual([used(80), reserve(60)]);
  expect(leave("plan", "usage")).toEqual([reserve(60)]);
});

it("settles the sentences that fit with the change of the assistant", () => {
  const { repo } = shift();
  /** What may not fit after these new texts. */
  function change(id: string, figures: Record<string, string>, leader?: string) {
    const state = repo.current("shift");
    const edit = ([place, after]: [string, string]) => ({
      place,
      before: (state && contentAt(state.draft, place)?.text) ?? "",
      after,
    });
    const set =
      state &&
      changeSet(state, id, [
        { title: "Figures", edits: Object.entries(figures).map(edit) },
        ...(leader
          ? [{ title: "Leader", needs: "Figures", edits: [edit(["ranking", leader])] }]
          : []),
      ]);
    if (!set) throw Error("Missing change");
    const next = repo.apply(operationFor(state, id, { kind: "apply", change: set }), "assistant");
    if (!next.ok) throw Error("Not applied");
    return claimValues(next.value, conflicts(next.value));
  }
  const blue = "Blue led the shift with 180 units.";
  // The first draft keeps its sentence on the reserve, which is wrong from here on. Blue still leads.
  expect(change("a", { "Blue-value": "180", "Total-value": "470" }, blue)).toEqual([reserve(60)]);
  expect(change("b", { "Red-value": "130", "Total-value": "480" })).toEqual([reserve(60)]);
  // Nothing but a person or a new sentence settles one that is wrong.
  expect(change("c", { "Gold-value": "190", "Total-value": "500" })).toEqual([blue, reserve(60)]);
});
