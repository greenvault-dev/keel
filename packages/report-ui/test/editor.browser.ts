import { CopyProvider } from "@keel-kit/copy/react";
import type { CommentMapping, Report } from "@keel-kit/documents";
import { createElement as h } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import { ReportEditor, type ReportEditorProps } from "../src/editor.tsx";

function paragraph(id: string, text: string) {
  return { kind: "paragraph" as const, id, text, marks: [] };
}

function mount(Menu?: ReportEditorProps["Menu"], selection = { from: 5, to: 5 }) {
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  onTestFinished(() => {
    root.unmount();
    node.remove();
  });
  const range = { id: "p", from: 5, to: 11 };
  const changed = vi.fn<(content: Report, mappings: CommentMapping[]) => void>();
  const conflict = vi.fn();
  const content = paragraph("p", "Keep anchor");
  const render = (second: string, focus = true) =>
    flushSync(() =>
      root.render(
        h(CopyProvider, {
          defaultLocale: "en",
          namespaces: [],
          children: h(ReportEditor, {
            ...(Menu && { Menu }),
            value: { blocks: [content, paragraph("q", second)] },
            readOnly: false,
            focus,
            label: { data: "Edit" },
            selection: { ...range, ...selection },
            anchors: [{ id: "note", range }],
            nextId: () => "split",
            onSelection: () => {},
            onChange: changed,
            onConflict: conflict,
          }),
        }),
      ),
    );
  render("Original");
  const input = node.querySelector<HTMLElement>('[role="textbox"]')!;
  return { input, changed, conflict, render };
}

it("restores the caret and maps the comment across a split, keyboard undo and redo", () => {
  const { input, changed } = mount();
  expect(document.activeElement).toBe(input);
  expect(document.getSelection()?.focusOffset).toBe(5);
  const press = (key: string, modifiers: KeyboardEventInit = {}) =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers }),
    );
  press("Enter");
  const split = {
    blocks: [paragraph("p", "Keep "), paragraph("split", "anchor"), paragraph("q", "Original")],
  };
  const moved = [{ id: "note", range: { id: "split", from: 0, to: 6 } }];
  expect(changed).toHaveBeenLastCalledWith(split, moved);
  press("z", { ctrlKey: true });
  expect(changed).toHaveBeenLastCalledWith(
    { blocks: [paragraph("p", "Keep anchor"), paragraph("q", "Original")] },
    [{ id: "note", range: { id: "p", from: 5, to: 11 } }],
  );
  press("Z", { metaKey: true, shiftKey: true });
  expect(changed).toHaveBeenLastCalledWith(split, moved);
});

it("keeps emphasis and updates offsets through formatted paste", () => {
  const { input, changed } = mount();
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/html", "<p><strong>bold</strong> <i>italics</i></p>");
  input.dispatchEvent(
    new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }),
  );
  expect(changed).toHaveBeenLastCalledWith(
    {
      blocks: [
        {
          ...paragraph("p", "Keep bold italicsanchor"),
          marks: [
            { kind: "strong", from: 5, to: 9 },
            { kind: "em", from: 10, to: 17 },
          ],
        },
        paragraph("q", "Original"),
      ],
    },
    [{ id: "note", range: { id: "p", from: 17, to: 23 } }],
  );
});

it("commits composition once alongside an incoming edit to another paragraph", async () => {
  const { input, changed, conflict, render } = mount();
  const compose = (type: string, data: string) =>
    input.dispatchEvent(new CompositionEvent(type, { bubbles: true, data }));
  compose("compositionstart", "");
  compose("compositionupdate", "か");
  const text = input.querySelector("p")?.firstChild;
  if (!(text instanceof Text)) throw new Error("Missing paragraph text");
  text.insertData(5, "か");
  document.getSelection()?.collapse(text, 6);
  await Promise.resolve();
  render("Incoming");
  expect(changed).not.toHaveBeenCalled();
  expect(input.textContent).toContain("Keep かanchor");
  compose("compositionupdate", "蚊");
  text.replaceData(5, 1, "蚊");
  document.getSelection()?.collapse(text, 6);
  compose("compositionend", "蚊");
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(conflict).not.toHaveBeenCalled();
  expect(changed).toHaveBeenCalledWith(
    { blocks: [paragraph("p", "Keep 蚊anchor"), paragraph("q", "Incoming")] },
    [{ id: "note", range: { id: "p", from: 6, to: 12 } }],
  );
});

it("applies a menu paste through the editor and ignores clipboard results after replacement", () => {
  let menu: Parameters<NonNullable<ReportEditorProps["Menu"]>>[0] | undefined;
  const { changed, render } = mount((props) => {
    menu = props;
    return props.children;
  });
  const first = menu?.textTarget?.();
  expect(first?.valid()).toBe(true);
  first?.replace("new ");
  expect(changed).toHaveBeenLastCalledWith(
    {
      blocks: [paragraph("p", "Keep new anchor"), paragraph("q", "Original")],
    },
    [{ id: "note", range: { id: "p", from: 9, to: 15 } }],
  );
  const second = menu?.textTarget?.();
  expect(second?.valid()).toBe(true);
  render("A newer report");
  expect(second?.valid()).toBe(false);
  second?.replace("late ");
  expect(changed).toHaveBeenCalledTimes(1);
});

it.each([
  [5, 11, "Keep replacement"],
  [5, 8, "Keep replacementhor"],
  [8, 11, "Keep ancreplacement"],
] as const)("detaches a comment when replacing offsets %i to %i", (from, to, expected) => {
  const { input, changed } = mount(undefined, { from, to });
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", "replacement");
  input.dispatchEvent(
    new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }),
  );
  expect(changed).toHaveBeenLastCalledWith(
    {
      blocks: [paragraph("p", expected), paragraph("q", "Original")],
    },
    [{ id: "note", range: null }],
  );
});
