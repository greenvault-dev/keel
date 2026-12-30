// What every arrangement of this example shares: the connection to the host, and the options of a workspace.
import { shellCopy } from "@keel-kit/app-shell";
import { canRestoreFocus } from "@keel-kit/app-shell/web";
import { chatCopy } from "@keel-kit/chat-state";
import { msg } from "@keel-kit/copy";
import { createKeyboardSlot, prefixed } from "@keel-kit/device";
import { browserStorage } from "@keel-kit/device/web";
import { documentStatus, isBlank } from "@keel-kit/documents";
import { createReloadHolds } from "@keel-kit/installable";
import { type OpenReport, type ReportUi, reportCopy, useReport } from "@keel-kit/report-ui";
import { workbookCopy } from "@keel-kit/report-ui/workbook";
import { viewportSource, webFrames } from "@keel-kit/ui-web";
import { Code, Markdown } from "@keel-kit/ui-web/markdown";
import { type WorkspaceOptions, workspaceCopy } from "@keel-kit/workspace";
import { workspaceHistory } from "@keel-kit/workspace/web";
import { type ComponentProps, useSyncExternalStore } from "react";
import { suggestedAsk } from "./asks.ts";
import { bindReports } from "./bindings.tsx";
import { createExampleClient, type ExampleClient } from "./client.ts";
import { exampleCopy, leftOut, toolFormats } from "./copy.ts";
import { standard } from "./protocol.ts";
import { requestOf } from "./request.ts";
import { routes } from "./routes.ts";
import { form, type registry, ui } from "./surface.tsx";
import { SEND_TOOL } from "./tools.ts";

const selected = new Map<string, string>();
export const client: ExampleClient = createExampleClient({
  selection: (id) => selected.get(id),
  stored: (documentId) => reports.openReport(client, documentId).draft.stored(),
  saved(documentId) {
    const { draft } = reports.openReport(client, documentId);
    const { promise, resolve } = Promise.withResolvers<void>();
    const look = () => {
      if (!draft.get().pending) resolve();
    };
    const cancel = draft.subscribe(look);
    look();
    return promise.finally(cancel);
  },
});
const session = browserStorage("session");
export const navigator: ReturnType<typeof workspaceHistory> = workspaceHistory(routes);
const holds = createReloadHolds();
export const reports: ReportUi = bindReports(holds, (doc, range) => selected.set(doc, range));
type BoxProps = ComponentProps<typeof ui.Composer>;
/** The message box with a request that fits the report beside it. An empty report has its own, see below. */
function MessageBox(props: BoxProps) {
  const { documentId } = client.current();
  if (documentId === undefined) return <ui.Composer {...props} />;
  return <Suggesting {...props} report={reports.openReport(client, documentId)} />;
}
function Suggesting({ report, ...props }: BoxProps & { report: OpenReport }) {
  const { state } = useReport(report);
  const { asked } = client.current();
  if (!state || isBlank(state.draft)) return <ui.Composer {...props} />;
  const ask = suggestedAsk(state.draft, asked === undefined ? undefined : requestOf(asked));
  return <ui.Composer {...props} placeholder={msg(exampleCopy, ask)} />;
}
/** Before a report goes out, the question says how many suggestions stay behind, as they are at that moment. */
const useRequestFacts: NonNullable<WorkspaceOptions<typeof registry>["chat"]["useRequestFacts"]> = (
  { tool },
  sessionKey,
) => {
  const report = reports.openReport(client, client.documentOf(sessionKey) ?? "");
  const { state } = useReport(report);
  return tool?.name === SEND_TOOL && state ? leftOut(documentStatus(state).pending) : [];
};
export const options: WorkspaceOptions<typeof registry> = {
  ui: { ...ui, Composer: MessageBox },
  host: client,
  holds,
  reports,
  form,
  navigator,
  routes,
  link: (route) => new URL(routes.codec.format(route), location.href).href,
  storage: session && prefixed(session, "workspace.author"),
  slot: createKeyboardSlot(viewportSource, { defaultHeight: 0 }),
  canRestoreFocus: () => canRestoreFocus(window),
  chat: {
    content: { Markdown, Code },
    scheduler: webFrames,
    chainCollapse: { afterSteps: 1 },
    toolFormats,
    useRequestFacts,
    composer: {
      emptyPlaceholder: msg(exampleCopy, "askFirst"),
      modes: { before: standard.modes },
    },
    speakerFor: (author) => (author.role === "person" ? "person" : "assistant"),
  },
};
export const namespaces = [
  reportCopy,
  workbookCopy,
  shellCopy,
  chatCopy,
  workspaceCopy,
  exampleCopy,
];

const subscribe = (cb: () => void) => client.controls.subscribe(cb);
/** What the host allows this author. It can change while a report is open. */
export const useAccess = () => useSyncExternalStore(subscribe, client.controls.get);
export function dispose(): void {
  navigator.dispose();
  client.dispose();
}
