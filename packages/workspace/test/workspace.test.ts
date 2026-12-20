import { memoryStorage } from "@keel-kit/device/testing/key-value-storage";
import { expect, it } from "vitest";
import { outputRoute, resolveRoute, target, taskPointer } from "../src/routes.ts";

const seed = { id: "report", title: "Output", head: "first" };
it("routes a saved comparison and a proposal to distinct destinations in the same task", () => {
  const route = target({ taskId: "a", documentId: seed.id, revisionId: null }, "chat");
  const link = {
    type: "document.output",
    documentId: seed.id,
    title: seed.title,
    revisionId: seed.head,
  } as const;
  expect(outputRoute(route, { ...link, kind: "saved" }, true).search).toEqual({
    task: "a",
    document: seed.id,
    revision: seed.head,
    pane: "report",
    compare: "1",
  });
  expect(outputRoute(route, { ...link, kind: "proposed", changeId: "update" }).search).toEqual({
    task: "a",
    document: seed.id,
    pane: "report",
    change: "update",
  });
});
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

it("keeps each task's last version and ignores pointers to unrelated tasks", () => {
  const storage = memoryStorage();
  const task = { id: "a", title: "A", sessionKey: "alpha", documentIds: ["report", "other"] };
  const library = {
    tasks: [task],
    documents: [seed, { id: "other", title: "Other", head: "two" }],
  };
  const key = { taskId: task.id, documentId: "other", revisionId: "one" };
  const pointer = taskPointer(storage, task.id);
  pointer?.save(key);
  const home = { page: "workspace", params: {}, search: {} };
  expect(resolveRoute(home, library, storage)).toEqual(key);
  pointer?.save({ ...key, taskId: "unrelated" });
  expect(resolveRoute(home, library, storage)).toEqual({
    taskId: task.id,
    documentId: "report",
    revisionId: null,
  });
  pointer?.save(key);
  expect(resolveRoute(home, { ...library, documents: [seed] }, storage)).toBeUndefined();
});
