import {
  createDocument,
  type DocumentCommand,
  type DocumentOperation,
  type DocumentState,
  operationFor,
  proposeEdit,
  type Report,
} from "@keel-kit/documents";
import { memoryDocumentStore } from "@keel-kit/documents/testing/document-store";
import { memoryResumeStore } from "@keel-kit/documents/testing/resume-store";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDraft } from "../src/draft.ts";
import { createReport } from "../src/report.ts";

const word = (key: string) => expect.objectContaining({ key });
const text = (first: string, second = "Keep 60.", third = "End."): Report => ({
  blocks: [first, second, third].map((words, i) => ({
    kind: "paragraph",
    id: ["first", "second", "third"][i] ?? "",
    text: words,
    marks: [],
  })),
});
const START = "Made 170.";

beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(() => void vi.useRealTimers());

async function opened() {
  const start = createDocument({
    id: "report",
    author: "author",
    title: "Output",
    report: text(START),
    revisionId: "one",
  });
  const inner = memoryDocumentStore(start);
  let n = 0;
  const ids = { next: () => "id" + ++n };
  /** Holds back what the author sends until it is opened. */
  let gate = Promise.withResolvers<void>();
  gate.resolve();
  const stored = async (): Promise<DocumentState> => {
    const result = await inner.load(start.id);
    if (!result.ok) throw result.error;
    return result.value;
  };
  const slow = {
    ...inner,
    async apply(operation: DocumentOperation) {
      await gate.promise;
      return inner.apply(operation);
    },
  };
  const host = { documents: slow, resume: memoryResumeStore() };
  const report = createReport(createDraft(start.id, slow, ids), host, start.id, ids);
  /** Another writer: a person, or the assistant with an applied change. */
  async function write(command: DocumentCommand) {
    const result = await inner.apply(operationFor(await stored(), ids.next(), command));
    if (!result.ok) throw result.error;
    await report.load();
  }
  const words = () =>
    report.get().state?.draft.blocks.map((block) => ("text" in block ? block.text : ""));
  /** Type into one paragraph, a while after whatever came before. */
  async function type(i: number, next: string, wait = 2000) {
    vi.advanceTimersByTime(wait);
    const state = report.get().state;
    if (!state) throw new Error("Not loaded");
    const blocks = state.draft.blocks.map((block, at) =>
      at === i && "text" in block ? { ...block, text: next } : block,
    );
    await report.draft.command({ kind: "edit", report: { blocks } });
  }
  const change = async (id: string, next: Report) => proposeEdit(await stored(), id, id, next);
  const suggest = async (id: string, next: Report) =>
    write({ kind: "propose", change: await change(id, next) });
  const assist = async (id: string, next: Report) =>
    write({ kind: "apply", change: await change(id, next) });
  /** What is sent from now on is stored only once the answer is called. */
  function hold() {
    gate = Promise.withResolvers();
    return gate.resolve;
  }
  await report.load();
  return { report, write, stored, words, type, suggest, assist, hold };
}

it("takes back typing and decisions in the order they happened, and brings them back", async () => {
  const { report, words, type, suggest } = await opened();
  await suggest("tally", text("Made 125."));
  await suggest("reserve", text(START, "Keep 80."));
  const seen = [words()];
  const then = async (run: Promise<unknown>) => {
    await run;
    seen.push(words());
  };
  await then(type(2, "End. One"));
  await then(report.accept("tally-edit"));
  await then(type(2, "End. One two"));
  await then(report.accept("reserve-edit"));
  await then(report.save());
  await then(type(2, "End. One two three"));
  // A save is no step.
  const steps = seen.filter((_, i) => i !== 5);
  for (const was of steps.slice(0, -1).toReversed()) {
    expect((await report.undo()).ok).toBe(true);
    expect(words()).toEqual(was);
  }
  expect(report.get()).toMatchObject({ canUndo: false, canRedo: true });
  expect(await report.undo()).toEqual({ ok: false, reason: word("noUndo") });
  for (const next of steps.slice(1)) {
    expect((await report.redo()).ok).toBe(true);
    expect(words()).toEqual(next);
  }
  expect(report.get()).toMatchObject({ canUndo: true, canRedo: false });
});

it("joins what is typed without a pause, and starts anew after one", async () => {
  const { report, words, type } = await opened();
  await type(2, "End. O");
  await type(2, "End. On", 100);
  await type(2, "End. One", 100);
  await type(2, "End. One two");
  await report.undo();
  expect(words()?.[2]).toBe("End. One");
  await report.undo();
  expect(words()?.[2]).toBe("End.");
});

it("goes on with a run although a letter repeats the one beside it", async () => {
  const { report, words, type } = await opened();
  await type(0, "mMade 170.");
  await type(0, "mMMade 170.", 100);
  await type(0, "mMmMade 170.", 100);
  await report.undo();
  expect(words()?.[0]).toBe(START);
  expect(report.get().canUndo).toBe(false);
});

it("takes an edit of the assistant back in one step and says so", async () => {
  const { report, words, assist, type } = await opened();
  await type(2, "End. Mine");
  await assist("correct", text("Made 125.", "Keep 105.", "End. Mine"));
  expect(await report.undo()).toMatchObject({ ok: true, said: word("undid") });
  expect(words()).toEqual([START, "Keep 60.", "End. Mine"]);
  expect(report.get().target).toHaveLength(2);
  expect(await report.redo()).toMatchObject({ ok: true, said: word("redid") });
  expect(words()).toEqual(["Made 125.", "Keep 105.", "End. Mine"]);
});

it("takes a word typed over back whole, also where the assistant wrote", async () => {
  const { report, words, assist, type } = await opened();
  await assist("lead", text("Made six boats."));
  report.select({ id: "first", from: 9, to: 14 });
  await type(0, "Made six s.");
  report.select({ id: "first", from: 10, to: 10 });
  await type(0, "Made six se.", 100);
  await report.save();
  await type(0, "Made six seven.", 100);
  await report.undo();
  expect(words()?.[0]).toBe("Made six boats.");
  expect(await report.undo()).toMatchObject({ ok: true, said: word("undid") });
  expect(words()?.[0]).toBe(START);
});

it("writes back what someone else wrote over, as one step of the author", async () => {
  const { report, words, write, type } = await opened();
  const range = { id: "second", from: 0, to: 8 };
  await write({ kind: "comment", comment: { id: "c", text: "Check", range } });
  await type(1, "Keep 60. By hand.");
  await write({ kind: "edit", report: text(START, "Provisional.") });
  await write({ kind: "edit", report: text("Made 9.", "Checked.") });
  await type(2, "End. More");
  // The notice stands for both.
  expect(report.get().news).toMatchObject({ detached: ["c"] });
  await write({ kind: "resolve-comment", commentId: "c", resolved: true });
  expect(report.get().news).toMatchObject({ detached: [] });
  expect(await report.get().news?.undo?.()).toEqual({ ok: true });
  expect(words()).toEqual([START, "Keep 60. By hand.", "End. More"]);
  expect(report.get().state?.comments).toMatchObject([{ id: "c", range }]);
  expect(report.get().news).toBeUndefined();
  await report.undo();
  expect(words()).toEqual(["Made 9.", "Checked.", "End. More"]);
  await report.redo();
  expect(words()?.[1]).toBe("Keep 60. By hand.");
  await report.undo();
  await report.undo();
  expect(words()?.[2]).toBe("End.");
});

it("keeps what was written later in the same place, and forgets news without a place", async () => {
  const { report, words, write, type } = await opened();
  await write({ kind: "edit", report: text("Made 9 or so.", "Checked.") });
  await type(0, "Made 9 or 10 so.");
  const { news } = report.get();
  expect(await news?.undo?.()).toEqual({ ok: false, reason: word("undoLate") });
  expect(words()).toEqual(["Made 9 or 10 so.", "Checked.", "End."]);
  expect(report.get().news?.id).toBe(news?.id);
  await type(0, "Mine.");
  await type(1, "Mine too.");
  expect(report.get().news).toBeUndefined();
});

it("forgets what could be repeated once something new happens", async () => {
  const { report, words, suggest, type } = await opened();
  await suggest("tally", text("Made 125."));
  await type(2, "Gone");
  await report.undo();
  await report.accept("tally-edit");
  expect(report.get().canRedo).toBe(false);
  await report.undo();
  expect(await report.redo()).toMatchObject({ ok: true, said: word("redid") });
  expect(words()).toEqual(["Made 125.", "Keep 60.", "End."]);
});

it("counts a rejection like any other decision", async () => {
  const { report, words, suggest, type, write } = await opened();
  await suggest("tally", text("Made 125."));
  await suggest("reserve", text(START, "Keep 80."));
  const status = () =>
    ["tally-edit", "reserve-edit"].map(
      (id) => report.get().changes.find((c) => c.id === id)?.status,
    );
  await report.accept("tally-edit");
  await report.reject("reserve-edit");
  expect(await report.undo()).toMatchObject({ ok: true, said: word("undid") });
  expect(status()).toEqual(["accepted", "open"]);
  await report.undo();
  expect(status()).toEqual(["open", "open"]);
  expect(words()?.[0]).toBe(START);
  await report.redo();
  await report.redo();
  expect(status()).toEqual(["accepted", "rejected"]);
  expect(report.get()).toMatchObject({ canRedo: false });
  // A button for the one change does the same.
  expect(await report.undo("reserve")).toMatchObject({ ok: true });
  expect(status()).toEqual(["accepted", "open"]);
  const again = await report.redo();
  expect(again).toMatchObject({ ok: true, said: word("rejectedAgain") });
  expect(status()).toEqual(["accepted", "rejected"]);
  // Its answer takes back what it names, also after something else was done.
  await type(2, "End. Mine");
  if (again.ok) expect(await again.undo?.()).toMatchObject({ ok: true, said: word("undid") });
  expect(status()).toEqual(["accepted", "open"]);
  expect(words()?.[2]).toBe("End. Mine");
  // It can be repeated as well when somebody else wrote the same words meanwhile.
  await report.reject("reserve-edit");
  await write({ kind: "edit", report: text("Made 125.", "Keep 80.", "End. Mine") });
  await report.undo();
  expect(await report.redo()).toMatchObject({ ok: true, said: word("rejectedAgain") });
});

it("goes back through the decision about an own suggestion to the typing that led to it", async () => {
  const { report, words, write } = await opened();
  const suggest = (end: string) => {
    vi.advanceTimersByTime(2000);
    return report.draft.command({
      kind: "suggest",
      id: "own",
      title: "Mine",
      report: text(START, "Keep 60.", end),
    });
  };
  await suggest("End. One");
  await suggest("End. One two");
  const after = () => report.get().changes[0]?.edits[0]?.after.trim();
  await report.accept("own-edit");
  const comment = { id: "c", text: "Check", range: { id: "third", from: 5, to: 12 } };
  await write({ kind: "comment", comment });
  await report.undo();
  expect(after()).toBe("One two");
  await report.undo();
  expect(after()).toBe("One");
  await report.undo();
  expect(report.get()).toMatchObject({ changes: [], canUndo: false });
  for (let i = 0; i < 3; i++) await report.redo();
  expect(words()?.[2]).toBe("End. One two");
  expect(report.get().state?.comments).toEqual([comment]);
});

it("counts no edit of another person, and keeps it", async () => {
  const { report, words, write, type } = await opened();
  await type(2, "End. Mine");
  await write({ kind: "edit", report: text(START, "Keep 61.", "End. Mine") });
  await report.undo();
  expect(words()).toEqual([START, "Keep 61.", "End."]);
  expect(report.get().canUndo).toBe(false);
});

it("says why a step cannot be taken back and goes on to the one before", async () => {
  const { report, words, write, type } = await opened();
  await type(1, "Keep 80.");
  await type(2, "End. Mine");
  await write({ kind: "edit", report: text(START, "Keep 80.", "End. Theirs") });
  expect(await report.undo()).toEqual({ ok: false, reason: word("undoLate") });
  expect(words()?.[1]).toBe("Keep 80.");
  expect(await report.undo()).toEqual({ ok: true });
  expect(words()).toEqual([START, "Keep 60.", "End. Theirs"]);
});

it("can undo a change again once the typing over it is taken back", async () => {
  const { report, words, assist, type } = await opened();
  await assist("correct", text("Made 125."));
  await type(0, "Made 126.");
  await report.undo();
  expect(words()?.[0]).toBe("Made 125.");
  expect(await report.undo()).toMatchObject({ ok: true });
  expect(words()?.[0]).toBe(START);
});

it("shares its steps with a button for one change", async () => {
  const { report, words, assist, type } = await opened();
  await type(2, "End. Mine");
  await assist("correct", text("Made 125.", "Keep 60.", "End. Mine"));
  await report.undo("correct");
  // What the button undid is no step any more, so the typing comes next.
  await report.undo();
  expect(words()).toEqual([START, "Keep 60.", "End."]);
  await report.redo();
  await report.redo("correct");
  expect(words()).toEqual(["Made 125.", "Keep 60.", "End. Mine"]);
  expect(await report.redo("correct")).toMatchObject({ ok: false });
});

it("does not repeat a change over what the author wrote there since", async () => {
  const { report, words, assist, type } = await opened();
  await assist("correct", text("Made 125."));
  await report.undo("correct");
  await type(0, "Made 141.");
  expect(await report.redo("correct")).toEqual({ ok: false, reason: word("redoLate") });
  expect(words()?.[0]).toBe("Made 141.");
});

it("keeps a comment on words that went and came back, also while the store is slow", async () => {
  const { report, write, stored, type, hold } = await opened();
  await type(2, "End. One");
  await type(2, "End. One two");
  const comment = { id: "c", text: "Check", range: { id: "third", from: 9, to: 12 } };
  await write({ kind: "comment", comment });
  await report.undo();
  expect(report.get().state?.comments).toEqual([{ ...comment, range: null }]);
  await report.redo();
  expect(report.get().state?.comments).toEqual([comment]);
  const settled = () => vi.waitFor(() => expect(report.get().pending).toBe(false));
  await settled();
  await type(2, "End. One two three");
  await report.undo();
  await settled();
  const open = hold();
  // The first one is on its way, and the others are joined behind it.
  for (const step of [report.undo, report.redo, report.redo]) await step();
  open();
  await settled();
  expect((await stored()).comments).toEqual([comment]);
});

it("finds the words of a change again after quick steps on both sides of them", async () => {
  const { report, words, assist, type, hold } = await opened();
  await type(2, "End. Mine");
  await type(0, "We " + START);
  await type(0, "We " + START + " Now");
  await assist("correct", text("We Made 125. Now", "Keep 60.", "End. Mine"));
  for (let i = 0; i < 4; i++) await report.undo();
  expect(words()?.[0]).toBe(START);
  await vi.waitFor(() => expect(report.get().pending).toBe(false));
  const open = hold();
  for (let i = 0; i < 3; i++) await report.redo();
  const last = report.redo();
  open();
  expect(await last).toMatchObject({ ok: true, said: word("redid") });
  expect(words()).toEqual(["We Made 125. Now", "Keep 60.", "End. Mine"]);
});

it("takes back a decision that is still on its way", async () => {
  const { report, words, suggest, hold } = await opened();
  await suggest("tally", text("Made 125."));
  const open = hold();
  const accepted = report.accept("tally-edit");
  await vi.waitFor(() => expect(report.get().deciding).toBe(true));
  expect(report.get().canUndo).toBe(true);
  const undone = report.undo();
  open();
  expect(await accepted).toMatchObject({ ok: true });
  expect(await undone).toMatchObject({ ok: true, said: word("undid") });
  expect(words()?.[0]).toBe(START);
});

it("starts empty with another text in place of the draft", async () => {
  const { report, type } = await opened();
  await type(2, "End. Mine");
  await report.restore("one");
  expect(report.get()).toMatchObject({ canUndo: false, canRedo: false });
});

it("marks what a suggestion changes while it is written, and keeps the comments", async () => {
  const { report, write, words } = await opened();
  await write({
    kind: "comment",
    comment: { id: "c", text: "Check", range: { id: "second", from: 5, to: 7 } },
  });
  await report.draft.command({
    kind: "suggest",
    id: "own",
    title: "Mine",
    report: text("Made 125.", "Please keep 60."),
  });
  expect(words()?.[0]).toBe(START);
  expect(report.marks("reviewing")).toEqual([
    expect.objectContaining({ kind: "comment", range: { id: "second", from: 12, to: 14 } }),
    expect.objectContaining({ range: { id: "first", from: 5, to: 9 }, replaced: "170." }),
    expect.objectContaining({ range: { id: "second", from: 0, to: 11 }, replaced: "Keep" }),
  ]);
  await report.undo();
  expect(report.marks("reviewing").map((mark) => mark.kind)).toEqual(["comment"]);
});
