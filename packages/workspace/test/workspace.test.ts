import { DocumentOutputSchema } from "@keel-kit/documents/tasks";
import { expect, it } from "vitest";
import { resolveRoute, target, workspacePane, workspaceRoutes } from "../src/routes.ts";

const seed = { id: "report", title: "Output", head: "first" };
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
