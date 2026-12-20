import { msg } from "@keel-kit/copy";
import { reportCopy } from "@keel-kit/report-ui";
import type { PrimitiveComponents, RowKindOf, UiRegistry } from "@keel-kit/ui-contracts";
import type { ComponentType, ReactNode } from "react";
import { word } from "./copy.ts";
import type { LibraryProps } from "./index.ts";

export function createLibrary<R extends UiRegistry>(
  ui: PrimitiveComponents<R, ReactNode>,
  rowKind?: RowKindOf<R>,
): ComponentType<LibraryProps> {
  return function Library({
    library,
    selectedDocument,
    selectedTask,
    openTask,
    openDocument,
    newTask,
    rename,
    taskLink,
    documentLink,
    openDraft,
    openSource,
  }: LibraryProps) {
    return (
      <ui.Stack gap={2}>
        {newTask && (
          <ui.Button label={word("newTask")} icon="add" variant="tinted" onPress={newTask} />
        )}
        <ui.Section label={word("tasks")}>
          {library.tasks.map((task) => {
            const open = () => openTask(task);
            const selected = selectedTask === task.id;
            const url = taskLink?.(task);
            const count = library.documents.reduce(
              (n, item) => (task.documentIds.includes(item.id) ? n + (item.pending ?? 0) : n),
              0,
            );
            return (
              <ui.Menu
                key={task.id}
                surface="task"
                label={word("more", { title: task.title })}
                items={[
                  { id: "open", label: word("open"), icon: "arrow-right", run: open },
                  ...(rename
                    ? [
                        {
                          id: "rename",
                          label: word("rename"),
                          icon: "edit",
                          run: () => rename({ target: "task", id: task.id, title: task.title }),
                        },
                      ]
                    : []),
                  ...(url
                    ? [{ id: "copy", label: msg(reportCopy, "copyLink"), icon: "link", copy: url }]
                    : []),
                ]}
              >
                {rowKind ? (
                  <ui.Row
                    kind={rowKind}
                    title={{ data: task.title }}
                    lead={{ type: "icon", icon: selected ? "check-circle" : "edit" }}
                    facts={[
                      { type: "text", text: count ? word("pending", { n: count }) : word("draft") },
                    ]}
                    selected={selected}
                    onOpen={open}
                  />
                ) : (
                  <ui.Button
                    label={{ data: task.title }}
                    variant={selected ? "tinted" : "quiet"}
                    onPress={open}
                  />
                )}
              </ui.Menu>
            );
          })}
        </ui.Section>
        <ui.Divider />
        <ui.Section label={word("library")}>
          {library.documents.map((doc) => {
            const open = () => openDocument(doc.id, doc.head);
            const selected = !selectedTask && selectedDocument === doc.id;
            return (
              <ui.Menu
                key={doc.id}
                surface="document"
                label={word("more", { title: doc.title })}
                items={[
                  { id: "open", label: word("open"), icon: "arrow-right", run: open },
                  ...(openDraft
                    ? [
                        {
                          id: "draft",
                          label: msg(reportCopy, "resume"),
                          icon: "edit",
                          run: () => openDraft(doc.id),
                        },
                      ]
                    : []),
                  ...(openSource
                    ? [
                        {
                          id: "source",
                          label: doc.revisionNumber
                            ? msg(reportCopy, "source", { revision: doc.revisionNumber })
                            : word("origin"),
                          icon: "link",
                          run: () => openSource(doc.id, doc.head),
                        },
                      ]
                    : []),
                  ...(documentLink
                    ? [
                        {
                          id: "copy",
                          label: msg(reportCopy, "copyLink"),
                          icon: "copy",
                          copy: documentLink(doc.id, doc.head),
                        },
                      ]
                    : []),
                  ...(rename
                    ? [
                        {
                          id: "rename",
                          label: word("renameDocument"),
                          icon: "edit",
                          run: () => rename({ target: "document", id: doc.id, title: doc.title }),
                        },
                      ]
                    : []),
                ]}
              >
                {rowKind ? (
                  <ui.Row
                    kind={rowKind}
                    title={{ data: doc.title }}
                    lead={{ type: "icon", icon: "clock" }}
                    facts={
                      doc.revisionNumber
                        ? [{ type: "text", text: word("revision", { n: doc.revisionNumber }) }]
                        : []
                    }
                    selected={selected}
                    onOpen={open}
                  />
                ) : (
                  <ui.Button
                    label={{ data: doc.title }}
                    variant={selected ? "tinted" : "quiet"}
                    onPress={open}
                  />
                )}
              </ui.Menu>
            );
          })}
        </ui.Section>
      </ui.Stack>
    );
  };
}
