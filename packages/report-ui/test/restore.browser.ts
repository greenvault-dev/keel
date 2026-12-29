import type { Label } from "@keel-kit/copy";
import { CopyProvider } from "@keel-kit/copy/react";
import {
  applyDocument,
  createDocument,
  type DocumentCommand,
  type DocumentOperation,
  operationFor,
  proposeEdit,
  type Report,
  type ReportView,
} from "@keel-kit/documents";
import { memoryDocumentStore } from "@keel-kit/documents/testing/document-store";
import { memoryResumeStore } from "@keel-kit/documents/testing/resume-store";
import type { NoticeProps, UiRegistry } from "@keel-kit/ui-contracts";
import { createElement as h, type ReactNode, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished } from "vitest";
import { page } from "vitest/browser";
import type { ReportPrimitives } from "../src/changes.tsx";
import { reportCopy } from "../src/copy.ts";
import { ReportEditor } from "../src/editor.tsx";
import { createReportUi } from "../src/panel.tsx";

const box = ({ children }: { children?: ReactNode }) => h("div", {}, children);
/** Just enough of a renderer to answer a question. */
const drawn: unknown = {
  Stack: box,
  Inline: box,
  Inset: box,
  Card: box,
  Menu: box,
  Notice: box,
  Text: ({ role }: { role?: string }) => h(role === "headline" ? "h2" : "p", {}, "Text"),
  Button: ({ label, onPress }: { label: { key: string }; onPress: () => void }) =>
    h("button", { onClick: onPress }, label.key),
};
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the parts draw with nothing else
const plain = drawn as ReportPrimitives<UiRegistry>;
const named = (label: Label | undefined) => (label && "key" in label ? label.key : "");
const NoticeOf = (notice: NoticeProps<UiRegistry>) =>
  h("div", { role: "status" }, [
    h("p", { key: "says" }, named(notice.title ?? notice.message)),
    notice.action &&
      h(
        "button",
        { key: "go", onClick: () => notice.action?.onPress() },
        named(notice.action.label),
      ),
    h("button", { key: "close", onClick: () => notice.onDismiss?.("person") }, "close"),
  ]);
const report = (text: string): Report => ({
  blocks: [{ kind: "paragraph", id: "lead", text, marks: [] }],
});

it("asks in a place of the app's own and then shows the draft there", async () => {
  let n = 0;
  let state = createDocument({
    id: "report",
    author: "author",
    title: "Report",
    report: report("First text."),
    revisionId: "one",
  });
  const apply = (command: DocumentCommand) => {
    const next = applyDocument(state, operationFor(state, "op" + ++n, command));
    if (!next.ok) throw next.error;
    state = next.value;
  };
  apply({ kind: "edit", report: report("Second text.") });
  apply({ kind: "save", revisionId: "two" });
  apply({ kind: "comment", comment: { id: "c", text: "Check", range: null } });
  const ids = { next: () => crypto.randomUUID() };
  const parts = createReportUi(plain, { Editor: ReportEditor, Preview: () => null, ids });
  const now = parts.openReport(
    { documents: memoryDocumentStore(state), resume: memoryResumeStore() },
    "report",
  );
  await now.load();
  await now.open("c");
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  onTestFinished(() => {
    root.unmount();
    node.remove();
  });
  let shown: ReportView | undefined;
  function App() {
    const [asks, ask] = useState(true);
    const [view, onView] = useState<ReportView>({
      pane: "report",
      mode: "editing",
      revisionId: "one",
    });
    shown = view;
    return [
      asks &&
        h(parts.RestoreCard, {
          key: "ask",
          report: now,
          revisionId: "one",
          onDone: () => ask(false),
        }),
      h(parts.ReportText, { key: "text", report: now, view, onView }),
    ];
  }
  // The dialog that asked for it is still closing.
  node.inert = true;
  flushSync(() =>
    root.render(
      h(CopyProvider, { defaultLocale: "en", namespaces: [reportCopy], children: h(App) }),
    ),
  );
  // The list beside it still has a comment open, and the saved version stays.
  expect(now.get().focus).toBeDefined();
  expect(shown?.revisionId).toBe("one");
  now.close();
  const question = page.getByRole("group", { name: "Restore this revision" });
  expect(document.activeElement).toBe(document.body);
  node.inert = false;
  await expect.element(question).toHaveFocus();
  // The place around it has the title.
  expect(question.element().querySelector("h2")).toBeNull();

  await page.getByRole("button", { name: "replace" }).click();
  await expect.element(question).not.toBeInTheDocument();
  expect(shown).toMatchObject({ pane: "report", mode: "editing", focus: "editor" });
  expect(shown?.revisionId).toBeUndefined();
  await expect.element(page.getByRole("textbox", { name: "Report content" })).toHaveFocus();
});

it("says over a saved version that the draft changed, once, and opens it", async () => {
  const documents = memoryDocumentStore(
    createDocument({
      id: "report",
      author: "author",
      title: "Report",
      report: report("First text."),
      revisionId: "one",
    }),
  );
  const ids = { next: () => crypto.randomUUID() };
  const parts = createReportUi(
    { ...plain, Page: box, EmptyState: () => null, Notice: NoticeOf },
    { Editor: ReportEditor, Preview: () => null, ids },
  );
  const host = { documents, resume: memoryResumeStore() };
  const now = parts.openReport(host, "report");
  let go: ((view: ReportView) => void) | undefined;
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  onTestFinished(() => {
    root.unmount();
    node.remove();
  });
  root.render(
    h(CopyProvider, {
      defaultLocale: "en",
      namespaces: [reportCopy],
      children: h(parts.PersistedReport, {
        host,
        documentId: "report",
        children: ({ onView, view }) => {
          go = onView;
          return h("p", {}, view.revisionId ?? "draft");
        },
      }),
    }),
  );
  const write = async (words: string) => {
    const result = await documents.load("report");
    if (!result.ok) throw result.error;
    const command = { kind: "edit", report: report(words) } as const;
    await documents.apply(operationFor(result.value, ids.next(), command));
    await now.load();
  };
  const notice = page.getByText("draftNews");
  await expect.element(page.getByText("draft", { exact: true })).toBeVisible();
  flushSync(() => go?.({ pane: "report", mode: "editing", revisionId: "one" }));
  await expect.element(page.getByText("one", { exact: true })).toBeVisible();
  await expect.element(notice).not.toBeInTheDocument();

  await write("Second text.");
  await expect.element(notice).toBeVisible();
  await page.getByRole("button", { name: "close" }).click();
  await expect.element(notice).not.toBeInTheDocument();
  await write("Third text.");
  await page.getByRole("button", { name: "openDraft" }).click();
  await expect.element(page.getByText("draft", { exact: true })).toBeVisible();
  // Whoever saw the draft is not told of it again.
  flushSync(() => go?.({ pane: "report", mode: "editing", revisionId: "one" }));
  await expect.element(page.getByText("one", { exact: true })).toBeVisible();
  await expect.element(notice).not.toBeInTheDocument();
});

const lines = (red: string, total: string): Report => ({
  blocks: [
    { kind: "paragraph", id: "red", text: red, marks: [] },
    { kind: "paragraph", id: "total", text: total, marks: [] },
  ],
});
it("names a place that does not fit only once the write is answered", async () => {
  const start = createDocument({
    id: "report",
    author: "author",
    title: "Report",
    report: lines("Red made 120.", "The total was 100."),
    revisionId: "one",
  });
  const change = proposeEdit(
    start,
    "sum",
    "Correct the total",
    lines("Red made 120.", "The total was 120."),
    ["red"],
  );
  const stored = applyDocument(start, operationFor(start, "first", { kind: "apply", change }));
  if (!stored.ok) throw stored.error;
  const documents = memoryDocumentStore(stored.value);
  const held: (() => void)[] = [];
  const slow = {
    ...documents,
    async apply(operation: DocumentOperation) {
      const result = await documents.apply(operation);
      await new Promise<void>((done) => held.push(done));
      return result;
    },
  };
  const ids = { next: () => crypto.randomUUID() };
  const parts = createReportUi(
    { ...plain, Page: box, EmptyState: () => null, Notice: NoticeOf },
    { Editor: ReportEditor, Preview: () => null, ids },
  );
  const host = { documents: slow, resume: memoryResumeStore() };
  const now = parts.openReport(host, "report");
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  onTestFinished(() => {
    root.unmount();
    node.remove();
  });
  root.render(
    h(CopyProvider, {
      defaultLocale: "en",
      namespaces: [reportCopy],
      children: h(parts.PersistedReport, {
        host,
        documentId: "report",
        children: () => h("p", {}, "ready"),
      }),
    }),
  );
  await expect.element(page.getByText("ready")).toBeVisible();
  const typed = now.draft.command({
    kind: "edit",
    report: lines("Red made 130.", "The total was 120."),
  });
  await expect.poll(() => now.get().pending).toBe(true);
  const notice = page.getByText("blocked", { exact: true });
  await expect.poll(() => held.length).toBe(1);
  for (const _ of "two") await new Promise(requestAnimationFrame);
  expect(notice.query()).toBeNull();
  held[0]?.();
  await typed;
  await expect.element(notice).toBeVisible();
});
