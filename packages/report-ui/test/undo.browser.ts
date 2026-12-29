import { CopyProvider } from "@keel-kit/copy/react";
import {
  createDocument,
  operationFor,
  proposeEdit,
  type Report,
  type ReportView,
} from "@keel-kit/documents";
import { memoryDocumentStore } from "@keel-kit/documents/testing/document-store";
import { memoryResumeStore } from "@keel-kit/documents/testing/resume-store";
import { anchorRef, type PopoverProps, type UiRegistry } from "@keel-kit/ui-contracts";
import { createElement as h, type ReactNode, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import { userEvent } from "vitest/browser";
import type { ReportPrimitives } from "../src/changes.tsx";
import { reportCopy } from "../src/copy.ts";
import { ReportEditor } from "../src/editor.tsx";
import { createReportUi } from "../src/panel.tsx";

const cell = (id: string, text: string) => ({ id, text, marks: [] });
const report = (lead = "Gold led the shift.", units = "1,250"): Report => ({
  blocks: [
    { kind: "paragraph", ...cell("lead", lead) },
    {
      kind: "table",
      id: "table",
      rows: [
        { id: "head", cells: [cell("team", "Team"), cell("made", "Units")] },
        { id: "red", cells: [cell("name", "Red shift"), cell("units", units)] },
      ],
    },
  ],
});
/** The place beside the text for a card. */
const anchored = [() => {}, anchorRef("beside")] as const;
const box = ({ children }: { children?: ReactNode }) => h("div", {}, children);
/** Just enough of a renderer to stand around the text. */
const drawn: unknown = {
  Stack: box,
  Inline: box,
  Card: box,
  Text: box,
  Notice: box,
  Menu: box,
  Sheet: box,
  KeyValue: box,
  Button: box,
  useAnchor: () => anchored,
  Popover: ({ children, initialFocus }: PopoverProps<ReactNode>) =>
    h("div", { role: "dialog", "data-focus": initialFocus }, children),
};
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the text draws with nothing else
const plain = drawn as ReportPrimitives<UiRegistry>;

/** An app with the text part, which can take it away and bring it back. */
async function opened(start: Report = report()) {
  const ids = { next: () => crypto.randomUUID() };
  const seed = createDocument({
    id: "report",
    author: "author",
    title: "Report",
    report: start,
    revisionId: "one",
  });
  const documents = memoryDocumentStore(seed);
  const parts = createReportUi(plain, { Editor: ReportEditor, Preview: () => null, ids });
  const now = parts.openReport({ documents, resume: memoryResumeStore() }, "report");
  await now.load();
  const node = document.createElement("div");
  node.style.minHeight = "400px";
  document.body.append(node);
  const root = createRoot(node);
  onTestFinished(() => {
    root.unmount();
    node.remove();
  });
  let show: (shown: boolean) => void;
  let turn: (view: ReportView) => void;
  function App() {
    const [shown, setShown] = useState(true);
    const [view, setView] = useState<ReportView>({ pane: "report", mode: "editing" });
    [show, turn] = [setShown, setView];
    return shown ? h(parts.ReportText, { report: now, view, onView: setView }) : null;
  }
  const app = h(CopyProvider, {
    defaultLocale: "en",
    namespaces: [reportCopy],
    children: h(App),
  });
  flushSync(() => root.render(app));
  return {
    node,
    now,
    show: (shown: boolean) => flushSync(() => show(shown)),
    turn: (view: ReportView) => flushSync(() => turn(view)),
    at: (id: string) => node.querySelector<HTMLElement>(`[data-report-id="${id}"]`)!,
    async suggest(id: string, next: Report) {
      const result = await documents.load("report");
      if (!result.ok) throw result.error;
      const change = proposeEdit(result.value, id, id, next);
      await documents.apply(operationFor(result.value, id, { kind: "propose", change }));
      await now.load();
    },
  };
}
const undo = () => userEvent.keyboard("{Control>}z{/Control}");
const redo = () => userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
const selected = () => String(getSelection());

it("takes back typing and decisions in turn and puts the caret there", async () => {
  const app = await opened();
  await app.suggest("tally", report(undefined, "1,300"));
  await userEvent.click(app.at("lead"));
  getSelection()?.collapse(app.at("lead").firstChild, 4);
  await userEvent.keyboard(" clearly");
  await app.now.accept("tally-edit");
  await vi.waitFor(() => expect(app.at("units").textContent).toBe("1,300"));
  await undo();
  await vi.waitFor(() => expect(app.at("units").textContent).toBe("1,250"));
  await vi.waitFor(() =>
    expect(app.node.querySelector("[role=status]")?.textContent).toBe("Undone: tally"),
  );
  // A caret, so that the next key replaces no figure.
  expect(app.at("units").dataset.editing).toBe("true");
  await undo();
  await vi.waitFor(() => expect(app.at("lead").textContent).toBe("Gold led the shift."));
  await userEvent.keyboard("en");
  expect(app.at("lead").textContent).toBe("Golden led the shift.");
  await undo();
  await vi.waitFor(() => expect(app.at("lead").textContent).toBe("Gold led the shift."));
  // The typing was new, so only it can be repeated.
  await redo();
  await redo();
  await vi.waitFor(() => expect(app.at("lead").textContent).toBe("Golden led the shift."));
  expect(app.at("units").textContent).toBe("1,250");
});

it("selects the word or number of a cell on a double click, and all of it on a third", async () => {
  const app = await opened();
  // The last cell ends the report.
  await userEvent.dblClick(app.at("units"));
  expect(selected()).toBe("1,250");
  await userEvent.keyboard("1,300");
  expect(app.at("units").textContent).toBe("1,300");
  await userEvent.dblClick(app.at("name"), { position: { x: 12, y: 12 } });
  expect(selected()).toBe("Red");
  await userEvent.tripleClick(app.at("name"), { position: { x: 12, y: 12 } });
  expect(selected()).toBe("Red shift");
});

it("takes a word that was typed over back in one step", async () => {
  const app = await opened(report("Gold made six boats."));
  await userEvent.dblClick(app.at("lead").firstChild!.parentElement!, {
    position: { x: 5, y: 8 },
  });
  const boats = "Gold made six ".length;
  getSelection()?.setBaseAndExtent(
    app.at("lead").firstChild!,
    boats,
    app.at("lead").firstChild!,
    boats + "boats".length,
  );
  await vi.waitFor(() => expect(app.now.get().selection?.from).toBe(boats));
  // It begins with the letter that the old word ends with.
  await userEvent.keyboard("s");
  await app.now.save();
  await userEvent.keyboard("even");
  expect(app.at("lead").textContent).toBe("Gold made six seven.");
  await undo();
  expect(app.at("lead").textContent).toBe("Gold made six boats.");
  await userEvent.click(app.at("units"));
  await userEvent.keyboard("90");
  await undo();
  expect(app.at("units").textContent).toBe("1,250");
});

it("leaves the keys to the text while a card is open beside it", async () => {
  const app = await opened();
  const range = { id: "lead", from: 0, to: 4 };
  await app.now.draft.command({ kind: "comment", comment: { id: "c", text: "Sure?", range } });
  const card = () => app.node.querySelector<HTMLElement>("[role=dialog]");
  await vi.waitFor(() => expect(app.node.querySelector("mark")).not.toBeNull());
  await userEvent.click(app.node.querySelector("mark")!);
  await vi.waitFor(() => expect(card()?.dataset.focus).toBe("none"));
  getSelection()?.collapse(app.node.querySelector("mark")!.firstChild, 2);
  await userEvent.keyboard(" d");
  expect(app.at("lead").textContent).toBe("Go dld led the shift.");
  expect(card()).not.toBeNull();
  // Whoever writes over the words is done with their comment.
  const words = app.node.querySelector("mark")!.firstChild!;
  getSelection()?.setBaseAndExtent(words, 0, words, words.textContent!.length);
  await userEvent.keyboard("Red");
  expect(app.at("lead").textContent).toBe("Red led the shift.");
  await vi.waitFor(() => expect(card()).toBeNull());
  await userEvent.keyboard("dish");
  expect(app.at("lead").textContent).toBe("Reddish led the shift.");
  await undo();
  await vi.waitFor(() => expect(app.node.querySelector("mark")?.textContent).toBe("Gold"));
  // Opened from elsewhere it takes them.
  const button = document.createElement("button");
  app.node.append(button);
  button.focus();
  await app.now.open("c");
  await vi.waitFor(() => expect(card()?.dataset.focus).toBe("first"));
});

it("goes back to the caret after a decision and selects no whole cell", async () => {
  const app = await opened();
  await app.suggest("tally", report(undefined, "1,300"));
  await userEvent.click(app.at("name"));
  const { id } = app.now.get().changes[0]!;
  const button = document.createElement("button");
  app.node.append(button);
  button.focus();
  await app.now.open(id);
  await app.now.accept(id);
  await vi.waitFor(() => expect(document.activeElement).not.toBe(button));
  await userEvent.keyboard("!");
  expect(app.at("name").textContent).toBe("Red shift!");
  expect(app.at("units").textContent).toBe("1,300");
});

it("comes back with the caret where the selection ended", async () => {
  const app = await opened();
  await userEvent.dblClick(app.at("lead"), { position: { x: 12, y: 8 } });
  expect(selected().trim()).toBe("Gold");
  app.show(false);
  app.show(true);
  await userEvent.keyboard("!");
  expect(app.at("lead").textContent).toBe("Gold! led the shift.");
  await undo();
  // Still in its place, but out of sight for a while, as beside the chat on a phone.
  await userEvent.dblClick(app.at("lead"), { position: { x: 12, y: 8 } });
  app.node.style.display = "none";
  await vi.waitFor(() => {
    const at = app.now.get().selection;
    expect(at && at.from === at.to).toBe(true);
  });
});

it("shows what a suggestion changes while it is written", async () => {
  const app = await opened();
  app.turn({ pane: "report", mode: "reviewing" });
  await userEvent.dblClick(app.at("units"));
  await userEvent.keyboard("1,300");
  expect(app.at("units").querySelector("del")?.textContent).toBe("1,250");
  expect(app.at("units").querySelector("mark")?.textContent).toBe("1,300");
  expect(app.now.get().state?.draft).toEqual(report());
});

it("goes on suggesting after another suggestion was looked at and rejected", async () => {
  const app = await opened();
  await app.suggest("lead", report("Red led the shift."));
  app.turn({ pane: "report", mode: "reviewing" });
  const { id } = app.now.get().changes[0]!;
  await app.now.open(id);
  app.now.close();
  await app.now.reject(id);
  await userEvent.dblClick(app.at("units"));
  await userEvent.keyboard("1,300");
  expect(app.at("units").querySelector("mark")?.textContent).toBe("1,300");
  expect(app.now.get().state?.draft).toEqual(report());
});

it("takes the caret from anywhere on the page of an empty report", async () => {
  const app = await opened({ blocks: [{ kind: "paragraph", ...cell("lead", "") }] });
  const input = app.node.querySelector("[role=textbox]")!;
  expect(input.getAttribute("aria-placeholder")).toMatch(/^Write here/);
  await userEvent.click(app.node, { position: { x: 100, y: 300 } });
  expect(document.activeElement).toBe(input);
  await userEvent.keyboard("Night");
  expect(app.at("lead").textContent).toBe("Night");
  expect(input.hasAttribute("aria-placeholder")).toBe(false);
});

it("takes Undo and Redo on the buttons around the text, and leaves a field its own", async () => {
  const app = await opened();
  const pane = document.createElement("section");
  const field = document.createElement("textarea");
  const button = document.createElement("button");
  const head = document.createElement("header");
  head.append(button);
  app.node.replaceWith(pane);
  pane.append(head, field, app.node);
  onTestFinished(() => pane.remove());
  await userEvent.click(app.at("lead"));
  await userEvent.keyboard("{End} Well done.");
  const written = "Gold led the shift. Well done.";
  field.focus();
  await undo();
  await userEvent.keyboard("Hi");
  await undo();
  await undo();
  expect(app.at("lead").textContent).toBe(written);
  button.focus();
  await undo();
  await vi.waitFor(() => expect(app.at("lead").textContent).toBe("Gold led the shift."));
  expect(document.activeElement).toBe(button);
  await redo();
  await vi.waitFor(() => expect(app.at("lead").textContent).toBe(written));
});

it("writes above and below a table at the edge of the report", async () => {
  const [, table] = report().blocks;
  const app = await opened({ blocks: [table!] });
  const texts = () => app.now.get().state?.draft.blocks.map((b) => ("text" in b ? b.text : b.id));
  const lines = () => app.node.querySelectorAll("[role=textbox] > p").length;
  await userEvent.click(app.at("units"));
  await userEvent.keyboard("{ArrowDown}");
  expect(lines()).toBe(1);
  // Left empty, it does not stay.
  await userEvent.keyboard("{ArrowUp}");
  expect(lines()).toBe(0);
  await userEvent.keyboard("{ArrowDown}After");
  expect(texts()).toEqual(["table", "After"]);
  await undo();
  await vi.waitFor(() => expect(texts()).toEqual(["table"]));
  expect(lines()).toBe(0);
  await userEvent.click(app.at("team"));
  await userEvent.keyboard("{ArrowUp}Before");
  expect(texts()).toEqual(["Before", "table"]);
});

it("takes a click below the last paragraph as one at its end", async () => {
  const [lead] = report().blocks;
  const app = await opened({ blocks: [lead!] });
  await userEvent.click(app.node, { position: { x: 100, y: 300 } });
  await userEvent.keyboard(" Well done.");
  expect(app.at("lead").textContent).toBe("Gold led the shift. Well done.");
});

it("uses the first key after the text got the focus", async () => {
  const app = await opened();
  await userEvent.click(app.at("lead"));
  getSelection()?.collapse(app.at("lead").firstChild, 1);
  await vi.waitFor(() => expect(app.now.get().selection?.from).toBe(1));
  const input = app.node.querySelector<HTMLElement>("[role=textbox]")!;
  input.blur();
  input.focus();
  await userEvent.keyboard("{ArrowLeft}Old ");
  expect(app.at("lead").textContent).toBe("Old Gold led the shift.");
});
