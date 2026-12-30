import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { AgentCommand } from "@keel-kit/agent-contract";
import { systemIds } from "@keel-kit/base";
import {
  changeGroups,
  contentAt,
  isOpen,
  isResult,
  operationFor,
  savedRevisions,
} from "@keel-kit/documents";
import { openDatabase } from "@keel-kit/sqlite-kit";
import { memoryDatabase } from "@keel-kit/sqlite-kit/testing/database";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { TEAM_LOGS } from "../src/logs.ts";
import { connectSessions, type SessionOptions } from "../src/server-sessions.ts";
import { createRepository } from "../src/server-store.ts";

const ORDER =
  "Check the figures against the team logs in the background, then send the report to Mira";
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).toReversed()) await clean();
});

async function open(options: SessionOptions = {}, db: DatabaseSync = memoryDatabase([])) {
  const repo = createRepository(db, "author");
  const host = await connectSessions(repo, { thinkingMs: 0, ...options });
  cleanups.push(async () => {
    await host.close();
    db.close();
  });
  const dispatch = async (key: string, command: AgentCommand) => {
    const body = JSON.stringify({ key, command });
    const request = new Request("http://localhost/", { method: "POST", body });
    const response = await host.dispatch(request);
    return z.object({ status: z.string() }).parse(await response.json()).status;
  };
  const shift = () => {
    const state = repo.current("shift");
    if (!state) throw Error("Missing report");
    return state;
  };
  return {
    db,
    repo,
    host,
    dispatch,
    shift,
    say: (key: string, text: string, clientId = systemIds.next()) =>
      dispatch(key, {
        op: "send",
        clientId,
        content: [{ type: "text", text }],
        meta: { documentId: "shift" },
      }),
    text: (place: string) => contentAt(shift().draft, place)?.text,
    /** What the author types into a place. */
    type(place: string, text: string) {
      const report = structuredClone(shift().draft);
      const leaf = contentAt(report, place);
      if (!leaf) throw Error("Missing place");
      leaf.text = text;
      const edit = { kind: "edit", report } as const;
      expect(repo.apply(operationFor(shift(), systemIds.next(), edit)).ok).toBe(true);
    },
    /** The titles of what waits for the author. */
    open: () =>
      changeGroups(shift()).flatMap((group) => (isOpen(shift(), group) ? [group.title] : [])),
    /** The key of the question that was asked last. */
    question(key: string) {
      const rows = db
        .prepare("SELECT body FROM conversation_entries WHERE scope=? ORDER BY seq")
        .all(key);
      const asked = z.object({ request: z.object({ requestKey: z.string() }) });
      const found = rows.flatMap(
        ({ body }) => asked.safeParse(JSON.parse(String(body))).data ?? [],
      );
      return found.at(-1)?.request.requestKey ?? "";
    },
    sent: () => repo.list("sent", z.object({ revision: z.number() })),
    started: () => repo.library().tasks.filter((task) => task.startedBy),
    thread: async (key: string) => (await host.threads()).find((thread) => thread.key === key),
    messages: () => JSON.stringify(repo.list("messages", z.unknown())),
    /** How often the report was given the figure of the log. */
    corrections: () =>
      shift().changes.flatMap(({ groups }) =>
        groups.filter(({ title }) => title === "Blue to 155"),
      ),
    results: () => shift().revisions.filter(isResult),
  };
}
type Desk = Awaited<ReturnType<typeof open>>;
/** What the disk holds at this moment, as after a crash. */
async function crash({ db }: Desk, options?: SessionOptions) {
  const directory = mkdtempSync(join(tmpdir(), "workspace-"));
  cleanups.push(() => rmSync(directory, { recursive: true }));
  const path = join(directory, "copy.db");
  db.prepare("VACUUM INTO ?").run(path);
  const copy = openDatabase({
    path,
    busyTimeoutMs: 1000,
    synchronous: "NORMAL",
    foreignKeys: true,
  });
  if (!copy.ok) throw Error(copy.error.message);
  return open(options, copy.value);
}
/** The conversation of the task that was started. */
async function find(desk: Desk) {
  const [task] = desk.started();
  return task && (await desk.thread(task.sessionKey));
}
const slow = { timeout: 15_000 };

it("hands a job over once, as a task with its own access that starts no others", async () => {
  const desk = await open();
  await desk.say("output", ORDER);
  await expect.poll(() => desk.started().length, slow).toBe(1);
  const [task] = desk.started();
  if (!task) throw Error("Missing task");
  expect(task).toMatchObject({
    documentIds: ["shift"],
    startedBy: { sessionKey: "output" },
    reads: [{ id: TEAM_LOGS, title: "Team logs" }],
  });
  await expect
    .poll(async () => (await desk.thread(task.sessionKey))?.phase, slow)
    .toBe("needs_input");
  expect(desk.text("Blue-value")).toBe("155");
  expect(desk.text("Total-value")).toBe("450");
  // The process ends while the question is open. The job is neither handed over nor done again.
  const later = await crash(desk);
  expect(later.started()).toEqual([task]);
  const row = await later.thread(task.sessionKey);
  expect(row).toMatchObject({ ending: "interrupted" });
  expect(later.results()).toHaveLength(1);
  await later.say(task.sessionKey, "Continue", row?.continues);
  await expect
    .poll(async () => (await later.thread(task.sessionKey))?.phase, slow)
    .toBe("needs_input");
  expect(later.corrections()).toHaveLength(1);
  expect(later.started()).toEqual([task]);
}, 40_000);

it("keeps one edit when the process ends before the edit is reported", async () => {
  const desk = await open({ holdMs: 20_000 });
  const { repo } = desk;
  const origin = { sessionKey: "output", turnId: "output-draft", itemId: "output-draft-prompt" };
  const made = repo.start({
    operationId: "one",
    title: "Check",
    request: "Check the figures against the team logs",
    documentId: "shift",
    reads: [{ id: TEAM_LOGS, title: "Team logs" }],
    startedBy: origin,
  });
  expect(
    repo.start({
      operationId: "one",
      title: "Other",
      request: "Again",
      documentId: "shift",
      reads: [],
      startedBy: origin,
    }),
  ).toEqual(made);
  if (!made.ok) throw Error(made.error.message);
  const key = made.value.sessionKey;
  const armed = await crash(desk, { holdMs: 20_000 });
  await expect.poll(() => armed.text("Blue-value"), slow).toBe("155");
  // The edit is there, and the conversation does not know yet.
  expect(armed.messages()).not.toContain('\\"applied\\"');
  const later = await crash(armed);
  expect(later.results()).toHaveLength(1);
  const row = await later.thread(key);
  expect(row).toMatchObject({ ending: "interrupted" });
  expect(await later.say(key, "Continue", row?.continues)).toBe("ok");
  await expect.poll(async () => (await later.thread(key))?.steps?.done, slow).toBe(3);
  await expect.poll(async () => (await later.thread(key))?.phase, slow).toBe("idle");
  expect(later.corrections()).toHaveLength(1);
  expect(later.text("Total-value")).toBe("450");
  expect(later.messages()).toContain('\\"applied\\"');
}, 40_000);

it("goes on after a stop in the middle of a step", async () => {
  const desk = await open({ thinkingMs: 600 });
  await desk.say("output", "Check the figures against the team logs in the background");
  await expect.poll(() => desk.messages(), slow).toContain("read_source");
  const key = desk.started()[0]?.sessionKey ?? "";
  expect(await desk.dispatch(key, { op: "interrupt" })).toBe("ok");
  await expect.poll(async () => (await desk.thread(key))?.ending, slow).toBe("stopped");
  await desk.say(key, "Continue", (await desk.thread(key))?.continues);
  await expect.poll(async () => (await desk.thread(key))?.phase, slow).toBe("idle");
  expect(desk.text("Total-value")).toBe("450");
  expect(desk.corrections()).toHaveLength(1);
}, 40_000);

it("leaves a figure to the author who typed it while the job ran, also through a crash and Continue", async () => {
  const desk = await open({ thinkingMs: 600 });
  await desk.say("output", ORDER);
  await expect.poll(() => desk.messages(), slow).toContain("read_source");
  // The assistant reads the report only after this.
  desk.type("Blue-value", "162");
  const later = await crash(desk);
  const row = await find(later);
  const key = row?.key ?? "";
  await later.say(key, "Continue", row?.continues);
  await expect.poll(() => later.open(), slow).toEqual(["Blue to 155"]);
  await later.dispatch(key, { op: "interrupt" });
  await expect.poll(async () => (await later.thread(key))?.ending, slow).toBe("stopped");
  await later.say(key, "Continue", (await later.thread(key))?.continues);
  await expect.poll(async () => (await later.thread(key))?.steps?.done, slow).toBe(3);
  await expect.poll(async () => (await later.thread(key))?.phase, slow).toBe("idle");
  expect(later.text("Blue-value")).toBe("162");
  expect(later.text("Gold-value")).toBe("175");
  expect(later.text("Total-value")).toBe("457");
  expect(later.open()).toEqual(["Blue to 155"]);
  expect(later.sent()).toEqual([]);
}, 60_000);

it("reads a message that waits before it sends anything, and asks again", async () => {
  const desk = await open();
  await desk.say("output", ORDER);
  const asks = () =>
    expect
      .poll(async () => (await find(desk))?.phase, slow)
      .toBe("needs_input")
      .then(() => find(desk));
  const key = (await asks())?.key ?? "";
  await desk.say(key, "Blue made 165, not 155");
  const allow = () =>
    desk.dispatch(key, {
      op: "respond",
      requestKey: desk.question(key),
      decision: { kind: "allow", scope: "once" },
    });
  await allow();
  await expect.poll(() => desk.text("Blue-value"), slow).toBe("165");
  await asks();
  expect(desk.sent()).toEqual([]);
  // Holding back is no failure.
  expect(desk.messages()).toContain("Nothing was sent, because a message was waiting.");
  expect(desk.messages()).not.toContain("The step failed.");
  const report = structuredClone(desk.shift().draft);
  const red = contentAt(report, "Red-value");
  if (!red) throw Error("Missing place");
  red.text = "130";
  const idea = { kind: "suggest", id: "mine", title: "Mine", report } as const;
  expect(desk.repo.apply(operationFor(desk.shift(), "idea", idea)).ok).toBe(true);
  await allow();
  await expect.poll(() => desk.sent().length, slow).toBe(1);
  await expect
    .poll(() => desk.messages(), slow)
    .toContain("1 suggestion is still open and not part of it.");
  expect(
    contentAt(savedRevisions(desk.shift()).at(-1)?.report ?? desk.shift().draft, "Blue-value")
      ?.text,
  ).toBe("165");
}, 40_000);

it("refuses what the facts of a task do not allow, whatever the assistant asks for", async () => {
  const desk = await open();
  const made = desk.repo.start({
    operationId: "one",
    title: "Check",
    request: ORDER,
    documentId: "shift",
    reads: [],
    startedBy: { sessionKey: "output", turnId: "a", itemId: "b" },
  });
  if (!made.ok) throw Error(made.error.message);
  const before = desk.shift();
  const later = await crash(desk);
  await expect.poll(() => later.messages(), slow).toContain("This task may not read that source.");
  const key = made.value.sessionKey;
  await expect.poll(async () => (await later.thread(key))?.phase, slow).toBe("idle");
  expect(later.shift()).toEqual(before);
  // It may not touch a report that is not its own either.
  const foreign = { ...made.value, documentIds: ["plan"] };
  later.repo.put("task", foreign.id, foreign);
  expect(await later.say(key, "Blue made 165, not 150").catch(() => "refused")).toBe("refused");
}, 40_000);

it("sends once when the process ends after sending", async () => {
  const desk = await open({ holdMs: 20_000 });
  await desk.dispatch("output", { op: "configure", settings: { mode: "full" } });
  await desk.say("output", "Send the report to Mira");
  await expect.poll(() => desk.repo.list("sent", z.unknown()).length, slow).toBe(1);
  const later = await crash(desk);
  const row = await later.thread("output");
  await later.say("output", "Continue", row?.continues);
  await expect.poll(() => later.messages(), slow).toContain("Mira has Revision 2.");
  expect(later.repo.list("sent", z.unknown())).toHaveLength(1);
  expect(savedRevisions(later.shift())).toHaveLength(2);
}, 40_000);

it("pauses at the limit, also after a restart, until somebody raises it", async () => {
  const desk = await open();
  desk.repo.put("grant", "author", { readonly: false, hideSource: false, limit: true });
  await desk.say("output", "Check the figures against the team logs in the background");
  await expect.poll(async () => (await find(desk))?.ending, slow).toBe("limit");
  const later = await crash(desk);
  const row = await find(later);
  expect(row).toMatchObject({ ending: "limit", used: 1 });
  if (!row) throw Error("Missing task");
  expect((await later.host.raise(row.key)).ok).toBe(true);
  await later.say(row.key, "Continue", row.continues);
  await expect.poll(async () => (await find(later))?.steps?.done, slow).toBe(3);
  await expect.poll(async () => (await find(later))?.phase, slow).toBe("idle");
  expect((await find(later))?.ending).toBeUndefined();
  expect(later.corrections()).toHaveLength(1);
}, 40_000);
