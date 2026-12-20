import type { PrimitiveComponents, UiRegistry } from "@keel-kit/ui-contracts";
import type { ComponentType, ReactNode } from "react";
import { word } from "./copy.ts";
import type { LibraryProps } from "./index.ts";

export function createLibrary<R extends UiRegistry>(
  ui: PrimitiveComponents<R, ReactNode>,
): ComponentType<LibraryProps> {
  return function Library({
    library,
    selectedDocument,
    selectedTask,
    openTask,
    openDocument,
    newTask,
  }: LibraryProps) {
    const { Stack } = ui;
    return (
      <Stack gap={2}>
        <ui.Section label={word("tasks")}>
          {newTask && <ui.Button label={word("newTask")} variant="secondary" onPress={newTask} />}
          {library.tasks.map((task) => (
            <ui.Button
              key={task.id}
              label={{ data: task.title }}
              variant={selectedTask === task.id ? "tinted" : "quiet"}
              onPress={() => openTask(task)}
            />
          ))}
        </ui.Section>
        <ui.Divider />
        <ui.Section label={word("library")}>
          {library.documents.map((doc) => (
            <ui.Button
              key={doc.id}
              label={{ data: doc.title }}
              variant={!selectedTask && selectedDocument === doc.id ? "tinted" : "quiet"}
              onPress={() => openDocument(doc.id, doc.head)}
            />
          ))}
        </ui.Section>
      </Stack>
    );
  };
}
