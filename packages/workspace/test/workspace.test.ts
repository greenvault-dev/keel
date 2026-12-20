import { expect, it } from "vitest";
import { resolveRoute, target } from "../src/routes.ts";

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
