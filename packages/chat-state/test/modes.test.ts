import { emptyTranscript } from "@keel-kit/agent-contract/transcript";
import { msg } from "@keel-kit/copy";
import { expect, it } from "vitest";
import { type ChatState, chatCopy, chatModes } from "../src/index.ts";

function state(mode: string | undefined, modes: string[] | undefined, pending?: string): ChatState {
  return {
    key: "x",
    mode: "live",
    rows: [],
    transcript: { ...emptyTranscript(), ...(modes && { handle: "h" }) },
    settings: mode === undefined ? {} : { mode },
    ...(modes && { offers: { modes } }),
    ...(pending !== undefined && { pendingSettings: { mode: pending } }),
    connection: "live",
    busy: false,
    draft: { text: "" },
    auth: "ok",
  };
}
const before = { ids: ["read", "auto"], start: "auto" };

it("lists an app's own, an engine's or Keel's modes in the order the session offers them", () => {
  const own = chatModes(state("draft", ["draft", "send"]), {
    before,
    labels: { draft: { name: { data: "Drafts only" } } },
  });
  expect(own).toEqual({
    current: "draft",
    modes: [
      { id: "draft", name: { data: "Drafts only" } },
      { id: "send", name: { data: "send" } },
    ],
  });
  const engine = chatModes(
    state("acceptEdits", ["plan", "default", "acceptEdits", "auto"], "plan"),
  );
  expect(engine).toMatchObject({ current: "acceptEdits", pending: "plan" });
  expect(engine?.modes[1]).toEqual({
    id: "default",
    name: msg(chatCopy, "modeAsk"),
    hint: msg(chatCopy, "modeAskHint"),
  });
  expect(chatModes(state(undefined, undefined), { before })).toMatchObject({
    current: "auto",
    modes: [{ id: "read" }, { id: "auto" }],
  });
});
it("replaces the words of a known mode and shows a current mode outside the offer", () => {
  const labels = { auto: { name: { data: "Fast" } } };
  expect(chatModes(state("custom", ["plan", "read-only", "auto"]), { labels })?.modes).toEqual([
    { id: "plan", name: msg(chatCopy, "modePlan"), hint: msg(chatCopy, "modePlanHint") },
    { id: "read-only", name: msg(chatCopy, "modeAsk"), hint: msg(chatCopy, "modeAskHint") },
    { id: "auto", name: { data: "Fast" } },
    { id: "custom", name: msg(chatCopy, "modeCustom"), hint: msg(chatCopy, "modeCustomHint") },
  ]);
  expect(chatModes(state("dontAsk", ["plan", "default"]))?.modes.at(-1)).toEqual({
    id: "dontAsk",
    name: { data: "dontAsk" },
  });
});
it("offers nothing to choose with fewer than two modes or an unknown one in force", () => {
  expect(chatModes(state("read", ["read"]))).toBeUndefined();
  expect(chatModes(state(undefined, undefined))).toBeUndefined();
  expect(chatModes(state(undefined, ["read", "auto"]), { before })).toBeUndefined();
});
