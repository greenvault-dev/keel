import { CopyProvider } from "@keel-kit/copy/react";
import {
  createDocument,
  type DocumentStore,
  operationFor,
  proposeEdit,
  type Report,
} from "@keel-kit/documents";
import { memoryDocumentStore } from "@keel-kit/documents/testing/document-store";
import { memoryResumeStore } from "@keel-kit/documents/testing/resume-store";
import type { ButtonProps, UiRegistry } from "@keel-kit/ui-contracts";
import { createRef, createElement as h, type ReactNode, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { type ReportPrimitives, useReport } from "../src/changes.tsx";
import { reportCopy } from "../src/copy.ts";
import { createDraft } from "../src/draft.ts";
import { ReportEditor, type ReportEditorHandle, type ReportEditorProps } from "../src/editor.tsx";
import { createReportUi } from "../src/panel.tsx";

const text = (id: string, value: string) => ({ id, text: value, marks: [] });
const paragraph = (id: string, value: string) => ({
  kind: "paragraph" as const,
  ...text(id, value),
});
const report = (lead = "Gold led the shift.", units = "120"): Report => ({
  blocks: [
    paragraph("lead", lead),
    {
      kind: "table",
      id: "table",
      rows: [
        { id: "red", cells: [text("team", "Red"), text("units", units)] },
        { id: "blue", cells: [text("other", "Blue"), text("more", "150")] },
      ],
    },
    paragraph("end", "End"),
  ],
});
type Given = Partial<ReportEditorProps>;
const ids = { next: () => crypto.randomUUID() };

/** An app that stores what the editor reports and can change it from outside. */
function open(given: Given = {}) {
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  onTestFinished(() => {
    root.unmount();
    node.remove();
  });
  let now: Given = {};
  let change: (next: Given) => void;
  function App() {
    const [state, setState] = useState<Given>({ value: report(), anchors: [], ...given });
    now = state;
    change = (next) => setState((last) => ({ ...last, ...next }));
    return h(ReportEditor, {
      value: report(),
      anchors: [],
      readOnly: false,
      label: { data: "Report" },
      nextId: ids.next,
      onSelection: () => {},
      onConflict: () => {},
      onChange: (value, anchors) => change({ value, anchors }),
      ...state,
    });
  }
  flushSync(() =>
    root.render(
      h(CopyProvider, { defaultLocale: "en", namespaces: [reportCopy], children: h(App) }),
    ),
  );
  return {
    node,
    at: (id: string) => node.querySelector<HTMLElement>(`[data-report-id="${id}"]`)!,
    cells: () => [...node.querySelectorAll("td, th")].map((cell) => cell.textContent),
    get now() {
      return now;
    },
    set: (next: Given) => flushSync(() => change(next)),
  };
}
function paste(node: HTMLElement, value: string, html?: string) {
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", value);
  if (html) clipboardData.setData("text/html", html);
  node
    .querySelector("[role=textbox]")!
    .dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
}

it("keeps the caret and the author's undo when an outside edit arrives while typing", async () => {
  const app = open();
  await userEvent.click(app.at("end"));
  await userEvent.keyboard("{End} one");
  const typed = app.now.value!;
  const outside = report("Overnight, Gold led the shift.", "125");
  app.set({ value: { blocks: [...outside.blocks.slice(0, 2), ...typed.blocks.slice(2)] } });
  await userEvent.keyboard(" two");
  expect(app.now.value?.blocks.at(-1)).toEqual(paragraph("end", "End one two"));
  await userEvent.keyboard("{Control>}z{/Control}");
  // Only the author's own words go.
  expect(app.now.value).toEqual(outside);
});

it("undoes the author's typing around a paragraph someone else put there", async () => {
  const app = open();
  await userEvent.click(app.at("end"));
  await userEvent.keyboard("{End}{Enter}Mine");
  const [lead, table, end, mine] = app.now.value!.blocks;
  const other = paragraph("theirs", "Theirs");
  app.set({ value: { blocks: [lead!, table!, end!, other, mine!] } });
  for (let i = 0; i < 4; i++) await userEvent.keyboard("{Control>}z{/Control}");
  expect(app.now.value).toEqual({ blocks: [...report().blocks, other] });
  for (let i = 0; i < 4; i++) await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
  const texts = app.now.value!.blocks.map((block) => "text" in block && block.text);
  expect(texts.filter((words) => words === "Theirs")).toHaveLength(1);
  expect(texts).toContain("Mine");
});

it("stays with its paragraph or cell when someone else moves it", async () => {
  const app = open();
  await userEvent.click(app.at("end"));
  await userEvent.keyboard("{End}");
  const [lead, table, end] = report().blocks;
  app.set({ value: { blocks: [end!, lead!, table!] } });
  await userEvent.keyboard("ing");
  expect(app.at("end").textContent).toBe("Ending");
  await userEvent.click(app.at("units"));
  if (table?.kind !== "table") throw new Error("No table");
  app.set({ value: { blocks: [lead!, { ...table, rows: table.rows.toReversed() }] } });
  await userEvent.keyboard("125");
  expect(app.cells()).toEqual(["Blue", "150", "Red", "125"]);
});

it("replaces a cell that is clicked again after undo", async () => {
  const app = open();
  await userEvent.click(app.at("units"));
  await userEvent.keyboard("125");
  expect(app.at("units").textContent).toBe("125");
  await userEvent.keyboard("{Control>}z{/Control}");
  expect(app.at("units").textContent).toBe("120");
  await userEvent.click(app.at("units"));
  expect(app.at("units").dataset.selected).toBe("true");
  await userEvent.keyboard("125");
  expect(app.at("units").textContent).toBe("125");
  await userEvent.click(app.at("units"));
  expect(app.at("units").dataset.editing).toBe("true");
  // Whoever left the report comes back to the cell as a whole.
  const other = document.body.appendChild(document.createElement("button"));
  onTestFinished(() => other.remove());
  other.focus();
  await userEvent.click(app.at("units"));
  expect(app.at("units").dataset.selected).toBe("true");
  await userEvent.keyboard("130");
  expect(app.at("units").textContent).toBe("130");
  // So does whoever gets the focus back from a card or a notice.
  other.focus();
  app.node.querySelector<HTMLElement>("[role=textbox]")!.focus();
  await userEvent.click(app.at("units"));
  await userEvent.keyboard("140");
  expect(app.at("units").textContent).toBe("140");
  // A double click edits, and the next click there places the caret.
  other.focus();
  await userEvent.dblClick(app.at("units"));
  await userEvent.click(app.at("units"));
  expect(app.at("units").dataset.editing).toBe("true");
});

it("aligns a column of numbers to the end for as long as it is one", () => {
  const app = open();
  const aligned = (id: string) => app.at(id).closest("td, th")!.getAttribute("data-numeric");
  expect([aligned("other"), aligned("more"), aligned("units")]).toEqual([null, "true", "true"]);
  const words = report();
  const table = words.blocks[1]!;
  if (table.kind === "table") table.rows[1]!.cells[1] = text("more", "Not counted");
  app.set({ value: words });
  expect([aligned("more"), aligned("units")]).toEqual([null, null]);
});

it("pastes a copied cell and a grid without breaking the table", async () => {
  const app = open();
  await userEvent.click(app.at("units"));
  paste(app.node, "125\n");
  expect(app.cells()).toEqual(["Red", "125", "Blue", "150"]);
  paste(app.node, "1\t2\n3\t4\n");
  expect(app.cells()).toEqual(["Red", "1", "Blue", "3"]);
  await vi.waitFor(() =>
    expect(app.node.querySelector("[role=status]")?.textContent).toContain("did not fit"),
  );
  expect(app.now.value?.blocks).toHaveLength(3);
});

it("pastes merged cells and paragraphs in cells as one value each", async () => {
  const app = open();
  await userEvent.click(app.at("team"));
  paste(
    app.node,
    "",
    "<table><tr><td colspan=2><p>North</p><p>yard</p></td></tr><tr><td>1</td><td><p>2<br>3</p></td></tr></table>",
  );
  expect(app.cells()).toEqual(["North yard", "", "1", "2 3"]);
  paste(app.node, "\t7\n8\t9");
  expect(app.cells()).toEqual(["", "7", "8", "9"]);
  await userEvent.keyboard("{Control>}z{/Control}{Control>}z{/Control}");
  expect(app.now.value).toEqual(report());
});

it("gives a comment its text back on undo", async () => {
  const range = { id: "lead", from: 0, to: 4 };
  const app = open({ anchors: [{ id: "note", range }] });
  await userEvent.dblClick(app.at("lead"), { position: { x: 8, y: 8 } });
  await userEvent.keyboard("{Delete}");
  expect(app.now.anchors).toEqual([{ id: "note", range: null }]);
  await userEvent.keyboard("{Control>}z{/Control}");
  expect(app.now.anchors).toEqual([{ id: "note", range }]);
});

const note = (to: number) => [{ id: "note", range: { id: "units", from: 0, to } }];
it("keeps a comment on the figure of a cell when another one is typed there", async () => {
  const app = open({ anchors: note(3) });
  await userEvent.click(app.at("units"));
  await userEvent.keyboard("1755");
  expect(app.now.anchors).toEqual(note(4));
  await userEvent.keyboard("{Control>}z{/Control}");
  expect(app.now.anchors).toEqual(note(3));
  await userEvent.click(app.at("end"));
  await userEvent.click(app.at("units"));
  await userEvent.keyboard("{Delete}");
  expect(app.now.anchors).toEqual(note(0));
  await userEvent.keyboard("96");
  expect(app.now.anchors).toEqual(note(2));
  await userEvent.keyboard("{Control>}z{/Control}{Control>}z{/Control}");
  expect(app.at("units").textContent).toBe("120");
  expect(app.now.anchors).toEqual(note(3));
});

it("selects a cell before the whole report", async () => {
  const app = open();
  await userEvent.click(app.at("units"));
  await userEvent.keyboard("13{Control>}a{/Control}9");
  expect(app.at("units").textContent).toBe("9");
  expect(app.at("lead").textContent).toBe("Gold led the shift.");
});

it("replaces only the paragraph that three taps selected", async () => {
  const app = open({ value: { blocks: [paragraph("one", "First"), paragraph("two", "Second")] } });
  const one = app.at("one");
  await userEvent.click(one);
  one.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }));
  // The browser goes on to the start of the next paragraph.
  getSelection()!.setBaseAndExtent(one.firstChild!, 0, app.at("two").firstChild!, 0);
  one.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 3 }));
  await userEvent.keyboard("New");
  expect(app.now.value).toEqual({ blocks: [paragraph("one", "New"), paragraph("two", "Second")] });
});

it("lets marks follow the text and opens them by pointer and keyboard", async () => {
  const onPress = vi.fn();
  const ref = createRef<ReportEditorHandle>();
  const app = open({
    ref,
    marks: [{ id: "a", kind: "comment", range: { id: "lead", from: 0, to: 4 }, onPress }],
  });
  const mark = () => app.node.querySelector<HTMLElement>("mark")!;
  const { x } = ref.current!.markRect("a")!;
  app.set({ value: report("Later, Gold led the shift.") });
  expect(mark().textContent).toBe("Gold");
  expect(ref.current!.markRect("a")!.x).toBeGreaterThan(x);
  await userEvent.click(mark());
  app.node.querySelector<HTMLElement>("[role=toolbar] button")!.focus();
  await userEvent.keyboard("{Enter}");
  expect(onPress).toHaveBeenCalledTimes(2);
  app.set({ readOnly: true });
  await userEvent.click(mark());
  expect(onPress).toHaveBeenCalledTimes(3);
  expect(app.now.value).toEqual(report("Later, Gold led the shift."));
});

it("brings a place out from under what lies over the end of the page", () => {
  const ref = createRef<ReportEditorHandle>();
  const lines = Array.from({ length: 9 }, (_, n) => paragraph("line" + n, "Line " + n));
  const app = open({ ref, value: { blocks: lines } });
  const page = app.node;
  Object.assign(page.style, { height: "160px", overflow: "auto", scrollPaddingBottom: "100px" });
  const top = () => app.at("line2").getBoundingClientRect().top;
  const seen = page.getBoundingClientRect();
  page.scrollTop += top() - seen.top - 80;
  expect(top()).toBeGreaterThan(seen.bottom - 100);
  ref.current!.reveal({ id: "line2", from: 0, to: 4 });
  expect(app.at("line2").getBoundingClientRect().bottom).toBeLessThanOrEqual(seen.bottom - 100);
});

it("sets the new words of the open change beside the old ones and hands out a place for its card", () => {
  let box: HTMLElement | null = null as HTMLElement | null;
  const ref = (el: HTMLElement | null) => {
    box = el;
  };
  const range = { id: "units", from: 0, to: 3 };
  const change = { id: "a", kind: "change", range, onPress: () => {}, replacement: "125" } as const;
  const app = open({ marks: [change], beside: { marks: ["a"], ref } });
  expect(app.at("units").querySelector("ins")?.textContent).toBe("125");
  const mark = app.node.querySelector("mark")!.getBoundingClientRect();
  const frame = box!.parentElement!.getBoundingClientRect();
  expect(parseFloat(box!.style.left)).toBeCloseTo(mark.left - frame.left, 0);
  expect(parseFloat(box!.style.height)).toBeCloseTo(mark.height, 0);
  app.set({ marks: [{ ...change, replacement: "130" }] });
  expect(app.at("units").querySelector("ins")?.textContent).toBe("130");
  // It is shown and never written.
  expect(app.now.value).toEqual(report());
});

it("shows a paragraph that a suggestion adds as the paragraph it becomes", () => {
  const range = { id: "end", from: 3, to: 3 };
  const change = { id: "a", kind: "change", range, replacement: "A source." } as const;
  const app = open({ marks: [{ ...change, block: { id: "new", kind: "paragraph" } }] });
  const added = () => app.node.querySelector("ins")!;
  const [end, block] = [app.at("end"), added()].map((el) => el.getBoundingClientRect());
  expect(added().closest("[data-report-id]")).toBeNull();
  expect(block!.top).toBeGreaterThanOrEqual(end!.bottom);
  expect(getComputedStyle(added()).fontWeight).toBe(getComputedStyle(app.at("end")).fontWeight);
  // Without a block the same words stand in the line.
  app.set({ marks: [change] });
  expect(app.at("end").contains(added())).toBe(true);
  expect(app.now.value).toEqual(report());
});

it("offers undo and redo in its menu only while there is something to take back", async () => {
  let menu: Parameters<NonNullable<Given["Menu"]>>[0] | undefined;
  const app = open({
    Menu: (props) => {
      menu = props;
      return props.children;
    },
  });
  const step = (name: "undo" | "redo") => menu!.textTarget!()![name];
  await userEvent.click(app.at("end"));
  expect([step("undo"), step("redo")]).toEqual([null, null]);
  await userEvent.keyboard("{End}ing");
  flushSync(step("undo")!);
  expect(app.now.value).toEqual(report());
  expect(step("undo")).toBeNull();
  flushSync(step("redo")!);
  expect(app.now.value?.blocks.at(-1)).toEqual(paragraph("end", "Ending"));
});

it("removes a mark with its text and brings it back on undo", async () => {
  const app = open({
    marks: [
      { id: "a", kind: "comment", range: { id: "units", from: 0, to: 3 }, onPress: () => {} },
    ],
  });
  const marked = () => app.node.querySelector("mark")?.textContent;
  await userEvent.click(app.at("units"));
  await userEvent.keyboard("{Delete}7");
  expect(marked()).toBeUndefined();
  expect(app.node.querySelector("[role=toolbar] button")).toBeNull();
  await userEvent.keyboard("{Control>}z{/Control}{Control>}z{/Control}");
  expect(app.at("units").textContent).toBe("120");
  expect(marked()).toBe("120");
  expect(app.node.querySelector("[role=toolbar] button")?.textContent).toContain("120");
});

it("keeps what is typed during a slow save", async () => {
  const seed = createDocument({
    id: "report",
    author: "author",
    title: "Report",
    report: report(),
    revisionId: "first",
  });
  const stored = memoryDocumentStore(seed);
  const gate = Promise.withResolvers<void>();
  const store: DocumentStore = {
    ...stored,
    async apply(operation) {
      if (operation.command.kind === "save") await gate.promise;
      return stored.apply(operation);
    },
  };
  const draft = createDraft(seed.id, store, ids);
  await draft.load();
  const app = open();
  const cancel = draft.subscribe(() => {
    const { state } = draft.get();
    if (state) app.set({ value: state.draft });
  });
  onTestFinished(cancel);
  app.set({
    onChange: (value) => void draft.command({ kind: "edit", report: value }),
  });
  await userEvent.click(app.at("end"));
  await userEvent.keyboard("{End}");
  const saved = draft.command({ kind: "save", revisionId: "second" });
  await userEvent.keyboard(" one two");
  // Someone else writes in another place meanwhile.
  await stored.apply(operationFor(seed, "other", { kind: "edit", report: report("Red led.") }));
  gate.resolve();
  await saved;
  await vi.waitFor(() => expect(draft.get().pending).toBe(false));
  const result = await stored.load(seed.id);
  if (!result.ok) throw result.error;
  expect(result.value.draft.blocks.at(-1)).toEqual(paragraph("end", "End one two"));
  expect(result.value.draft.blocks[0]).toEqual(paragraph("lead", "Red led."));
  expect(app.at("end").textContent).toBe("End one two");
});

const box = ({ children }: { children?: ReactNode }) => h("div", {}, children);
const Button = (p: ButtonProps<UiRegistry>) =>
  h(
    "button",
    { onClick: () => p.onPress?.(), disabled: p.disabled },
    "key" in p.label ? p.label.key : "",
  );
/** Just enough of a renderer to press what a list shows. */
const drawn: unknown = {
  Stack: box,
  Inline: box,
  Card: box,
  Section: box,
  Text: box,
  KeyValue: box,
  Notice: box,
  Press: box,
  Button,
};
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the list draws with nothing else
const plain = drawn as ReportPrimitives<UiRegistry>;
it("decides one change for a double press and keeps the keyboard on the button", async () => {
  const start = createDocument({
    id: "report",
    author: "author",
    title: "Report",
    report: report(),
    revisionId: "first",
  });
  const documents = memoryDocumentStore(start);
  for (const [id, next] of [
    ["lead", report("Red led the shift.")],
    ["units", report("Gold led the shift.", "125")],
  ] as const) {
    const now = await documents.load("report");
    if (!now.ok) throw now.error;
    const change = proposeEdit(now.value, id, id, next);
    await documents.apply(operationFor(now.value, id, { kind: "propose", change }));
  }
  const parts = createReportUi(plain, {
    Editor: ReportEditor,
    Preview: () => null,
    ids,
  });
  const opened = parts.openReport({ documents, resume: memoryResumeStore() }, "report");
  await opened.load();
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  onTestFinished(() => {
    root.unmount();
    node.remove();
  });
  const List = () => (useReport(opened).state ? h(parts.ChangeList, { report: opened }) : null);
  const provider = { defaultLocale: "en", namespaces: [reportCopy], children: h(List) };
  flushSync(() => root.render(h(CopyProvider, provider)));
  const accept = () => [...node.querySelectorAll("button")].find((b) => b.innerText === "accept")!;
  const waiting = () => opened.get().changes.filter((c) => c.status === "open").length;
  accept().focus();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(waiting()).toBe(1));
  await userEvent.keyboard("{Enter}");
  await opened.show("units");
  expect(waiting()).toBe(1);
  expect(document.activeElement).toBe(accept());
});
