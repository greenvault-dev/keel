import { type Label, msg } from "@keel-kit/copy";
import type { Library, Task, TaskIndex } from "@keel-kit/documents/tasks";
import { reportCopy, versionCommands, versionName } from "@keel-kit/report-ui/commands";
import {
  type IconOf,
  type MenuItemProps,
  type PrimitiveComponents,
  type RowKindOf,
  type UiRegistry,
  uiWord,
} from "@keel-kit/ui-contracts";
import {
  type ComponentType,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { word } from "./copy.ts";
import type { WorkspaceSurface } from "./surfaces.ts";

export { workspaceCopy } from "./copy.ts";

export function useLibrary(
  tasks: TaskIndex,
  subscribe?: (refresh: () => void) => () => void,
): {
  library: Library | null | undefined;
  refresh: () => Promise<void>;
} {
  // A refresh that fails keeps the last list, so what is open stays open.
  const [loaded, set] = useState<{ tasks: TaskIndex; library: Library | null }>();
  const token = useRef(0);
  const refresh = useCallback(() => {
    const call = ++token.current;
    function finish(library: Library | null) {
      if (token.current !== call) return;
      set((last) => (library || last?.tasks !== tasks ? { tasks, library } : last));
    }
    return tasks.list().then(
      (result) => finish(result.ok ? result.value : null),
      () => finish(null),
    );
  }, [tasks]);
  useEffect(() => {
    void refresh();
    const cancel = subscribe?.(() => void refresh());
    return () => {
      ++token.current;
      cancel?.();
    };
  }, [refresh, subscribe]);
  return { library: loaded?.tasks === tasks ? loaded.library : undefined, refresh };
}

export interface RenameTarget {
  target: "task" | "document";
  id: string;
  title: string;
}
/** What goes on in a conversation that is not open: it asks something, it works, or it has an answer that nobody has
 * seen. */
export type TaskActivity = "waiting" | "working" | "news";

export interface LibraryProps {
  /** In the order the lists have. A document of a task is a saved one once it has a `revisionNumber`. Before that
   * only its task leads to it. `head` and the number are the version that its row names and opens. `approved` says that
   * it is an approved one. */
  library: Library;
  tasksHeading?: boolean;
  selectedTask?: string;
  selectedDocument?: string;
  /** By the `sessionKey` of the task. Leave out the one whose conversation is on screen. */
  activity?: Readonly<Record<string, TaskActivity>>;
  openTask(this: void, task: Task): void;
  openDocument(this: void, id: string, revision: string): void;
  newTask?(this: void): void;
  rename?(this: void, item: RenameTarget): void;
  openDraft?(this: void, id: string): void;
  /** Opens the revision with what the draft changed since. */
  compareDraft?(this: void, id: string, revision: string): void;
  openSource?(this: void, id: string, revision: string): void;
  taskLink?(this: void, task: Task): string | undefined;
  documentLink?(this: void, id: string, revision: string): string;
}
/** More saved documents than this start folded, so that the tasks stay the first thing in the list. */
const UNFOLDED = 5;

export function createLibrary<R extends UiRegistry>(
  ui: PrimitiveComponents<R, ReactNode>,
  rowKind?: RowKindOf<R>,
): ComponentType<LibraryProps> {
  const { Menu, Row, Button } = ui;
  interface EntryProps {
    surface: WorkspaceSurface;
    title: string;
    icon: "edit" | "clock" | "comment";
    /** It stands out, because somebody has to do something there. */
    calls?: boolean;
    facts: readonly Label[];
    selected: boolean;
    items: readonly MenuItemProps<IconOf<R>>[];
    open(this: void): void;
    rename?: (() => void) | undefined;
  }
  function Entry({
    surface,
    title,
    icon,
    calls,
    facts,
    selected,
    items,
    open,
    rename,
  }: EntryProps) {
    return (
      <Menu
        surface={surface}
        more="on-demand"
        label={word("more", { title })}
        items={[
          ...items,
          ...(rename
            ? [
                {
                  id: "rename",
                  section: "name" as const,
                  label: word("rename"),
                  run: rename,
                },
              ]
            : []),
        ]}
      >
        {rowKind ? (
          <Row
            kind={rowKind}
            title={{ data: title }}
            lead={calls ? { type: "tile", icon, tone: "accent" } : { type: "icon", icon }}
            facts={facts.map((text) => ({ type: "text", text }))}
            selected={selected}
            onOpen={open}
          />
        ) : (
          <Button label={{ data: title }} variant={selected ? "tinted" : "quiet"} onPress={open} />
        )}
      </Menu>
    );
  }
  return function Library({
    library: { tasks, documents },
    tasksHeading = true,
    selectedDocument,
    selectedTask,
    activity,
    openTask,
    openDocument,
    newTask,
    rename,
    taskLink,
    documentLink,
    openDraft,
    compareDraft,
    openSource,
  }: LibraryProps) {
    const saved = documents.filter(
      ({ id, revisionNumber }) =>
        revisionNumber !== undefined || !tasks.some((task) => task.documentIds.includes(id)),
    );
    const long = saved.length > UNFOLDED;
    const [unfolded, unfold] = useState<boolean>();
    const folded = long && !(unfolded ?? saved.some(({ id }) => id === selectedDocument));
    return (
      <ui.Stack gap={2}>
        {newTask && <Button label={word("newTask")} icon="add" variant="quiet" onPress={newTask} />}
        <ui.Section {...(tasksHeading && tasks.length && { label: word("tasks") })}>
          {tasks.map((task) => {
            const { id, title } = task;
            const open = () => openTask(task);
            const selected = selectedTask === id;
            const url = taskLink?.(task);
            const now = activity?.[task.sessionKey];
            const calls = now === "waiting";
            const count = documents.reduce(
              (n, item) => (task.documentIds.includes(item.id) ? n + (item.pending ?? 0) : n),
              0,
            );
            return (
              <Entry
                key={id}
                surface="task"
                title={title}
                icon={calls ? "comment" : "edit"}
                calls={calls}
                facts={[
                  ...(now ? [word(now)] : []),
                  ...(count ? [msg(reportCopy, "suggestionCount", { n: count })] : []),
                ]}
                selected={selected}
                open={open}
                items={[
                  { id: "open", label: word("open"), run: open },
                  ...(url
                    ? [
                        {
                          id: "copy-link",
                          label: uiWord("copyLink"),
                          copy: url,
                        },
                      ]
                    : []),
                ]}
                rename={rename && (() => rename({ target: "task", id, title }))}
              />
            );
          })}
        </ui.Section>
        <ui.Section
          {...(saved.length && { label: word("library") })}
          {...(long && { collapsed: folded, onToggle: (next) => unfold(!next) })}
          {...(folded && { count: saved.length })}
        >
          {saved.map(({ id, title, head, revisionNumber, approved }) => {
            const open = () => openDocument(id, head);
            return (
              <Entry
                key={id}
                surface="document"
                title={title}
                icon="clock"
                facts={
                  revisionNumber
                    ? [versionName(revisionNumber, approved ? "approved" : undefined)]
                    : []
                }
                selected={selectedDocument === id}
                open={open}
                items={versionCommands({
                  open,
                  openDraft: openDraft && (() => openDraft(id)),
                  compare: compareDraft && (() => compareDraft(id, head)),
                  source: openSource && (() => openSource(id, head)),
                  link: documentLink?.(id, head),
                })}
                rename={rename && (() => rename({ target: "document", id, title }))}
              />
            );
          })}
        </ui.Section>
      </ui.Stack>
    );
  };
}
