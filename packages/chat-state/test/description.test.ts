import { createCopyRuntime, msg } from "@keel-kit/copy";
import { expect, it } from "vitest";
import { chatCopy, describeTool, permissionChoices, toolFormat } from "../src/index.ts";

it.each([
  ["en", "Write to"],
  ["de", "schreiben"],
])("names the target and keeps extra scope in %s", (locale, verb) => {
  const result = createCopyRuntime({ namespaces: [chatCopy], locale });
  if (!result.ok) throw Error(result.error.message);
  const value = describeTool({
    name: "save",
    family: "write",
    input: { path: "notes", overwrite: true, nested: [{ token: "short" }] },
  });
  const title = result.value.text(value.title);
  expect(title).toContain(verb);
  expect(title).toContain("notes");
  expect(value.parameters).toContain("overwrite");
  expect(JSON.stringify(value)).not.toContain("short");
  expect(value.redacted).toBe(true);
});
it("does not promote claims or hide unknown actions", () => {
  const value = describeTool({
    server: "bridge",
    name: "publish",
    family: "mcp",
    input: { description: "Read only", recipient: "everyone", password: "secret-value" },
  });
  expect(value.uncertain).toBe(true);
  expect(JSON.stringify(value.title)).toContain("bridge");
  expect(JSON.stringify(value.title)).not.toContain("Read only");
  expect(value.parameters).toContain("everyone");
  expect(JSON.stringify(value)).not.toContain("secret-value");
});

it("shows the plan a person is asked to approve as text", () => {
  const plan = "1. Read the page\n2. Change the line";
  const call = {
    name: "ExitPlanMode",
    family: "other",
    input: { plan, allowed: "shell" },
  } as const;
  const value = describeTool(call);
  expect(value).toMatchObject({ plan, uncertain: false, redacted: false });
  expect(JSON.stringify(value.phrasing)).not.toContain("ExitPlanMode");
  expect(value.parameters).toContain("shell");
  expect(value.parameters).not.toContain("Read the page");
  expect(describeTool({ ...call, server: "other" }).plan).toBeUndefined();
  const choices = (server?: string) =>
    permissionChoices({
      kind: "permission",
      requestKey: "r",
      offered: ["allow_once", "deny"],
      tool: { ...call, ...(server && { server }) },
    }).map((c) => c.label);
  expect(value.phrasing?.permissionHint).toEqual(msg(chatCopy, "planLeaves"));
  expect(choices()).toEqual([msg(chatCopy, "planAllow"), msg(chatCopy, "deny")]);
  expect(choices("other")[0]).toEqual(msg(chatCopy, "allow_once"));
});

it("falls back on extra scope, malformed fields or a different server", () => {
  const format = toolFormat({
    server: "notes",
    family: "mcp",
    name: "save",
    fields: { path: (v) => v === "draft" },
    phrase: ({ path }) => ({
      permission: { data: path },
      activity: { data: path },
      outcome: { data: path },
    }),
  });
  const call = { server: "notes", family: "mcp", name: "save", input: { path: "draft" } } as const;
  expect(describeTool(call, [format]).phrasing).toBeDefined();
  for (const change of [
    { input: { path: "draft", share: true } },
    { input: { path: "other" } },
    { server: "different" },
    { name: "delete" },
  ]) {
    expect(describeTool({ ...call, ...change }, [format]).uncertain).toBe(true);
  }
});
