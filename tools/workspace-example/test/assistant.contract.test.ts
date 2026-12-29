import type { AgentCommand } from "@keel-kit/agent-contract";
import { systemIds } from "@keel-kit/base";
import { contentAt, operationFor, savedRevisions } from "@keel-kit/documents";
import { memoryDatabase } from "@keel-kit/sqlite-kit/testing/database";
import { expect, it } from "vitest";
import { z } from "zod";
import { connectSessions } from "../src/server-sessions.ts";
import { createRepository } from "../src/server-store.ts";

const StatusSchema = z.object({ status: z.string() });
const PROMPT = "The final Gold tally was 125, not 170. Correct the report.";

async function desk(thinkingMs: number) {
  const db = memoryDatabase([]);
  const repo = createRepository(db, "author");
  const host = await connectSessions(repo, { thinkingMs });
  const text = (place: string) => {
    const state = repo.current("shift");
    return state && contentAt(state.draft, place)?.text;
  };
  async function dispatch(command: AgentCommand) {
    const request = new Request("http://localhost/", {
      method: "POST",
      body: JSON.stringify({ key: "output", command }),
    });
    const response = await host.dispatch(request);
    return response.ok ? StatusSchema.parse(await response.json()).status : response.status;
  }
  return {
    repo,
    text,
    /** What the assistant has read, done and said so far. */
    conversation: () => JSON.stringify(repo.list("messages", z.unknown())),
    dispatch,
    ask: (prompt: string, documentId = "shift") =>
      dispatch({
        op: "send",
        clientId: systemIds.next(),
        content: [{ type: "text", text: prompt }],
        meta: { documentId },
      }),
    close: async () => {
      await host.close();
      db.close();
    },
  };
}

it("edits the report as a step of the answer and leaves what the author wrote meanwhile", async () => {
  const { repo, text, conversation, ask, close } = await desk(1000);
  try {
    expect(await ask(PROMPT, "plan")).toBe(403);
    expect(await ask(PROMPT)).toBe("ok");
    // It has read the report and still thinks.
    await expect.poll(conversation).toContain("tool_result");
    const state = repo.current("shift");
    if (!state) throw Error("Missing draft");
    const report = structuredClone(state.draft);
    const reserve = contentAt(report, "recommendation");
    if (!reserve) throw Error("Missing sentence");
    reserve.text = "Keep 80 units of capacity in reserve.";
    expect(repo.apply(operationFor(state, "typing", { kind: "edit", report })).ok).toBe(true);
    await expect.poll(() => text("Total-value"), { timeout: 3000 }).toBe("395");
    expect(text("recommendation")).toBe("Keep 80 units of capacity in reserve.");
    const change = repo.current("shift")?.changes.at(-1);
    expect(change?.groups.map((group) => group.status)).toEqual([
      "accepted",
      "accepted",
      "pending",
    ]);
    expect(change?.origin?.sessionKey).toBe("output");
  } finally {
    await close();
  }
});

it("sends the draft as a new revision and knows later who got it", async () => {
  const { repo, conversation, ask, dispatch, close } = await desk(0);
  try {
    expect(await dispatch({ op: "configure", settings: { mode: "full" } })).toBe("ok");
    expect(await ask("Send the report to Mira")).toBe("ok");
    await expect.poll(conversation, { timeout: 5000 }).toContain("Mira has Revision 2.");
    // What the question before it shows.
    expect(conversation()).toContain(
      '"input":{"to":"Mira","report":"Shift totals report","version":"draft"}',
    );
    const state = repo.current("shift");
    expect(state && savedRevisions(state)).toHaveLength(2);
    expect(await ask("Welche Version hat Mira bekommen?")).toBe("ok");
    await expect.poll(conversation, { timeout: 5000 }).toContain("ging Version 2 an Mira");
  } finally {
    await close();
  }
});

it("asks before it sends a report whose total does not fit", async () => {
  const { repo, conversation, ask, dispatch, close } = await desk(0);
  try {
    expect(await dispatch({ op: "configure", settings: { mode: "full" } })).toBe("ok");
    const state = repo.current("shift");
    if (!state) throw Error("Missing draft");
    const report = structuredClone(state.draft);
    const red = contentAt(report, "Red-value");
    if (!red) throw Error("Missing figure");
    red.text = "135";
    expect(repo.apply(operationFor(state, "typing", { kind: "edit", report })).ok).toBe(true);
    expect(await ask("Send the report to Mira")).toBe("ok");
    await expect
      .poll(conversation, { timeout: 5000 })
      .toContain("The table gives something else for the total and one sentence. Shall I correct");
    expect(conversation()).not.toContain("send_report");
    expect(await ask("Send it as it is")).toBe("ok");
    await expect.poll(conversation, { timeout: 5000 }).toContain("Mira has Revision 2.");
  } finally {
    await close();
  }
});

it("changes nothing in Read", async () => {
  const { text, conversation, ask, dispatch, close } = await desk(0);
  try {
    expect(await dispatch({ op: "configure", settings: { mode: "read" } })).toBe("ok");
    expect(await ask(PROMPT)).toBe("ok");
    await expect.poll(conversation, { timeout: 5000 }).toContain("The report stays as it is.");
    expect(text("Total-value")).toBe("440");
  } finally {
    await close();
  }
});
