import { memoryStorage } from "@keel-kit/device/testing/key-value-storage";
import { DocumentOutputSchema } from "@keel-kit/documents/tasks";
import { expect, it } from "vitest";
import {
  defaultRoutes,
  outputRoute,
  readDestination,
  resolveRoute,
  target,
  taskPointer,
  workspacePane,
  workspaceRoutes,
} from "../src/routes.ts";

const seed = { id: "report", title: "Output", head: "first" };
it("routes a saved comparison and a proposal to distinct destinations in the same task", () => {
  const route = target({ taskId: "a", documentId: seed.id, revisionId: null }, "chat");
  const link = {
    type: "document.output",
    documentId: seed.id,
    title: seed.title,
    revisionId: seed.head,
    revisionNumber: 1,
  } as const;
  expect(outputRoute(defaultRoutes, route, { ...link, kind: "saved" }, true).search).toEqual({
    task: "a",
    document: seed.id,
    revision: seed.head,
    pane: "report",
    compare: "1",
  });
  expect(
    outputRoute(defaultRoutes, route, { ...link, kind: "proposed", changeId: "update" }).search,
  ).toEqual({
    task: "a",
    document: seed.id,
    pane: "report",
    change: "update",
  });
  // What a task left opens as it was, and has neither a number nor a change to name.
  const result = {
    type: "document.output",
    kind: "result",
    documentId: seed.id,
    title: seed.title,
    revisionId: "left",
  } as const;
  expect(outputRoute(defaultRoutes, route, result).search).toEqual({
    task: "a",
    document: seed.id,
    revision: "left",
    pane: "report",
  });
  // An edit that is already in the draft leads to the same place.
  const edited = outputRoute(defaultRoutes, route, {
    ...link,
    kind: "edited",
    changeId: "update",
    applied: [{ id: "tally", title: "Update the tally" }],
    suggested: [],
  });
  expect(readDestination(edited)).toMatchObject({
    task: "a",
    revision: undefined,
    change: "update",
    compare: false,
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

it("uses the supplied page, path and codec throughout navigation", () => {
  const options = { appId: "writing", page: "reports", path: "/app/desk" } as const;
  const routes = workspaceRoutes(options);
  expect(routes.app("View")).toMatchObject({ id: "writing", home: "reports" });
  expect(routes.task("task")).toMatchObject({ page: "reports", search: { task: "task" } });
  const destination = routes.target(
    { taskId: "task", documentId: "a/b", revisionId: "v2" },
    "preview",
    "copy",
  );
  const url = new URL(routes.codec.format(destination), "https://example.com");
  expect(url.pathname).toBe(options.path);
  expect(routes.codec.parse(url)).toEqual(destination);
  expect(
    outputRoute(routes, destination, {
      type: "document.output",
      kind: "saved",
      revisionNumber: 1,
      title: seed.title,
      documentId: seed.id,
      revisionId: seed.head,
    }).page,
  ).toBe(options.page);
  expect(workspaceRoutes({ ...options, codec: routes.codec }).codec).toBe(routes.codec);
});

it("resumes chat only with a task and falls back to the report for unknown panes", () => {
  expect(workspacePane("chat", false)).toBe("report");
  expect(workspacePane("chat", true)).toBe("chat");
  expect(workspacePane("preview", false)).toBe("preview");
  expect(workspacePane("custom", true)).toBe("report");
});

it("requires a typed output link with a positive revision number", () => {
  const row = {
    type: "document.output",
    kind: "saved",
    documentId: "report",
    revisionId: "first",
    title: "Output",
    revisionNumber: 1,
  };
  expect(DocumentOutputSchema.parse(row)).toEqual(row);
  expect(DocumentOutputSchema.safeParse({ ...row, type: "document.unknown" }).success).toBe(false);
  expect(DocumentOutputSchema.safeParse({ ...row, revisionNumber: 0 }).success).toBe(false);
});
