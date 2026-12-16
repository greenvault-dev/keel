import { createCopyRuntime } from "@keel-kit/copy";
import { expect, it } from "vitest";
import { chatCopy, describeTool } from "../src/index.ts";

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
