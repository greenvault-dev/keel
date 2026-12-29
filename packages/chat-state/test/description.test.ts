import { applyEvents, emptyTranscript } from "@keel-kit/agent-contract/transcript";
import { createCopyRuntime, type Label, msg } from "@keel-kit/copy";
import { expect, it } from "vitest";
import {
  chatCopy,
  deriveRows,
  describeTool,
  permissionChoices,
  type ToolFormat,
  toolFormat,
} from "../src/index.ts";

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
  expect(value.facts.map((f) => f.field)).toEqual(["overwrite", "nested"]);
  // The title tells the path. It is still listed, because a shortened path would hide something.
  expect(value.more.map((f) => f.field)).toEqual(["path"]);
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
  expect(value.facts).toContainEqual({
    field: "recipient",
    label: { data: "Recipient" },
    value: { data: "everyone" },
  });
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
  expect(value.facts.map((f) => f.field)).toEqual(["allowed"]);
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

const read = (locale: string) => {
  const runtime = createCopyRuntime({ namespaces: [chatCopy], locale });
  if (!runtime.ok) throw Error(runtime.error.message);
  const { value } = runtime;
  return (label: Label) => value.text(label);
};
it.each([
  [{ name: "commandExecution", family: "shell", input: { command: "make" } }, 'Run "make"?'],
  [{ name: "webSearch", family: "web", input: { query: "tides" } }, 'Search for "tides"?'],
  [
    { name: "mcp__keel__send_order", server: "keel", family: "mcp", input: {} },
    "Allow “Send order · keel”?",
  ],
  [
    { name: "mcp__keel__order", server: "keel", title: "Send order", family: "mcp", input: {} },
    "Allow “Send order”?",
  ],
] as const)("asks about %o in plain words", (call, question) => {
  const said = describeTool(call);
  expect(read("en")(said.question)).toBe(question);
  expect(JSON.stringify([said.title, said.facts])).not.toMatch(/mcp__/);
  expect(said.uncertain).toBe("server" in call && !("title" in call));
});
it.each([
  [undefined, { word: msg(chatCopy, "refusedByMode") }],
  [
    "Reports go to your own team only.",
    { word: msg(chatCopy, "notDone"), reason: { data: "Reports go to your own team only." } },
  ],
])("tells the person, not the model, why a step did not run", (forPerson, outcome) => {
  const body = [
    { type: "settings", settings: { mode: "read" } },
    {
      type: "item_open",
      kind: "tool",
      itemId: "s",
      tool: { name: "save", family: "write", input: {} },
    },
    {
      type: "request_open",
      by: "policy",
      request: { kind: "permission", requestKey: "r", itemId: "s", offered: ["deny"] },
    },
    {
      type: "request_closed",
      requestKey: "r",
      how: "answered",
      by: "policy",
      decision: {
        kind: "deny",
        message: "Do not call this tool again.",
        ...(forPerson && { forPerson }),
      },
    },
  ];
  const t = applyEvents(
    emptyTranscript(),
    body.map((b, i) => ({ seq: i + 1, at: 0, v: 1, body: b })),
  );
  const [row] = deriveRows(t, { products: new Map(), outbox: new Map() });
  expect(row?.kind === "chain" && row.steps[0]?.outcome).toEqual(outcome);
});

it("lists what the app's words leave out, and shows an edit as old and new", () => {
  const send: ToolFormat = {
    name: "send",
    family: "other",
    describe: () => ({
      activity: { data: "Send the report to Mira" },
      permission: { data: "Send the report to Mira?" },
      outcome: { data: "Sent the report to Mira" },
      facts: [{ field: "report", label: { data: "Report" }, value: { data: "Totals" } }],
    }),
  };
  const input = { to: "Mira", report: "r1", copy: "me" };
  const said = describeTool({ name: "send", family: "other", input }, [send]);
  expect(said.more.map((f) => f.field)).toEqual(["copy"]);

  const edit = { path: "a.md", old_string: "170", new_string: "125" };
  expect(describeTool({ name: "edit", family: "write", input: edit }).facts).toEqual([
    {
      field: "old_string",
      label: msg(chatCopy, "changed"),
      value: { data: "125" },
      was: { data: "170" },
    },
  ]);
});

const change = (path: string) => ({ path, kind: "update" });
it("says how many files a step writes", () => {
  const call = { name: "fileChange", family: "write" } as const;
  const changes = [change("one.txt"), change("two.txt"), change("two.txt")];
  const value = describeTool({ ...call, input: { changes } });
  expect(value.question).toEqual(msg(chatCopy, "writeFilesAsk", { n: 2 }));
  expect(value.facts.map((f) => f.value)).toEqual([{ data: "one.txt" }, { data: "two.txt" }]);
  expect(JSON.stringify(value.more)).toContain("update");
  // A change that names no file is not counted away.
  const unclear = describeTool({ ...call, input: { changes: [...changes, {}] } });
  expect(unclear.uncertain).toBe(true);
});
