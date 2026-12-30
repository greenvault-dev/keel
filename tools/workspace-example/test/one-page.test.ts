import { readFileSync } from "node:fs";
import { scriptedMessagesClient } from "@keel-kit/agent-contract/testing/messages-client";
import { systemClock as clock, systemIds as ids } from "@keel-kit/base";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { openChat } from "../src/one-page.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

it("answers in one page without a server", async () => {
  const chat = openChat(
    scriptedMessagesClient(({ prompt }) => ({ say: "You wrote " + prompt }), { clock, ids }),
  );
  await chat.send([{ type: "text", text: "Hello" }]);
  await vi.waitFor(() => expect(JSON.stringify(chat.getState().rows)).toContain("You wrote Hello"));
  chat.dispose();
});

it("puts what a tool did into the answer that called it", async () => {
  const client = scriptedMessagesClient(
    ({ prompt, results }) =>
      results.length
        ? { say: "Done." }
        : { call: { tool: "save_note", input: { text: "About " + prompt } } },
    { clock, ids },
  );
  const chat = openChat(client);
  await chat.send([{ type: "text", text: "tides" }]);
  const kinds = () =>
    chat.getState().rows.flatMap((row) => {
      if (row.kind === "product") return [z.object({ text: z.string() }).parse(row.data).text];
      return row.kind === "prompt" || row.kind === "text" ? [row.kind] : [];
    });
  // A message sent any sooner joins the first answer.
  await vi.waitFor(() => expect(chat.getState().transcript.lastTurn?.outcome).toBe("completed"));
  await chat.send([{ type: "text", text: "boats" }]);
  await vi.waitFor(() =>
    expect(kinds()).toEqual(["prompt", "About tides", "text", "prompt", "About boats", "text"]),
  );
  chat.dispose();
});

it.each([
  ["ts", "one-page.ts"],
  ["tsx", "note-tool.tsx"],
])("is the code that the README of chat-ui shows", (language, file) => {
  // The first line of the file points to the README and is left out there.
  const code = read("../src/" + file)
    .split("\n")
    .slice(1)
    .join("\n");
  const block = "```" + language + "\n" + code + "```";
  const shown = read("../../../packages/chat-ui/README.md").includes(block);
  expect(shown, `Copy src/${file} into the README without its first line`).toBe(true);
});
