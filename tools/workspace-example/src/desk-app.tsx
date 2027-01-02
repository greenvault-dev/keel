// Another app from the same parts: the text without cards, every change in a pane of its own, comments below them,
// and rows in the chat that mark their places while pointed at and keep Undo behind a swipe.

import { stateWord } from "@keel-kit/chat-state/threads";
import type { ChatUi } from "@keel-kit/chat-ui";
import { msg, translate } from "@keel-kit/copy";
import { useLabel } from "@keel-kit/copy/react";
import { DocumentOutputSchema } from "@keel-kit/documents";
import { type OpenReport, reportCopy, useReport, type VersionProps } from "@keel-kit/report-ui";
import {
  createWorkspace,
  type WorkspaceController,
  type WorkspaceOutputProps,
  type WorkspaceProps,
  workspaceCopy,
} from "@keel-kit/workspace";
import { type ReactNode, useEffect, useState } from "react";
import { exampleCopy } from "./copy.ts";
import { dispose, namespaces, options, reports, useAccess } from "./host.tsx";
import { Options } from "./options.tsx";
import { type registry, Surface, ui } from "./surface.tsx";

const { ReportText, ReportStatus, ReportLayers, ChangeList, CommentList, usePlace } = reports;
const { de = workspaceCopy.messages } = workspaceCopy.translations;
/** This app's own names for two things. All other words stay those of the workspace. */
const packs = [
  translate(workspaceCopy, "en", {
    ...workspaceCopy.messages,
    library: "Saved reports",
    workspace: "Writing desk",
  }),
  translate(workspaceCopy, "de", {
    ...de,
    library: "Gespeicherte Berichte",
    workspace: "Schreibtisch",
  }),
];

const {
  useWorkspaceController,
  useResults,
  Report,
  Conversation,
  Layers,
  Output,
  TaskLine,
  shell,
} = createWorkspace<typeof registry>({
  ...options,
  Options,
  chat: {
    ...options.chat,
    products: {
      "document.": ({ data }, _, { ResultRow }) => {
        const output = DocumentOutputSchema.safeParse(data).data;
        return output && <Results output={output} ResultRow={ResultRow} />;
      },
    },
  },
});

function Results({
  output,
  ResultRow,
}: WorkspaceOutputProps & Pick<ChatUi<typeof registry>, "ResultRow">): ReactNode {
  const results = useResults(output);
  if (!results.length) return <Output output={output} />;
  return results.map(({ actions = [], ...row }) => (
    <ResultRow
      key={row.id}
      {...row}
      kind="result"
      actions={actions.map((action) => {
        if (action.id === "undo") return { ...action, swipe: "undo" };
        // A press runs the first action that is left. It shows the places and never redoes the change by surprise.
        return action.id === "redo" ? { ...action, menuOnly: true } : action;
      })}
    />
  ));
}

/** What opens over the text. Changes and comments have panes of their own. */
const LAYERS = ["history", "compare", "restore", "approve", "export"] as const;
const PLACES = ["report", "changes", "comments", "chat"] as const;
type Place = (typeof PLACES)[number];
const nameOf = (place: Place) =>
  place === "report" || place === "chat" ? msg(workspaceCopy, place) : msg(reportCopy, place);

type List = Extract<Place, "changes" | "comments">;
/** The lists stand on the page. What asks for one leads to its pane, and what is shown in the text leads back. */
function Follow({
  report,
  route,
  onList,
}: Pick<WorkspaceController, "route"> & {
  report: OpenReport;
  onList(this: void, list?: List): void;
}) {
  const { target, layer } = useReport(report);
  const kind = layer?.kind;
  // Another place starts at its own pane, before a list that was asked for there comes up.
  useEffect(() => onList(), [route]);
  useEffect(() => {
    if (kind !== "changes" && kind !== "comments") return;
    onList(kind);
    report.openLayer(null);
  }, [kind]);
  useEffect(() => {
    if (target) onList();
  }, [target]);
  return null;
}
function Lists({ place, shown }: { place: VersionProps; shown: Place | undefined }) {
  const { report, readOnly = false, onSource } = place;
  const part = { report, readOnly, ...(onSource && { onSource }) };
  return (
    <>
      <section className="desk-pane" hidden={!!shown && shown !== "changes"}>
        <ui.Bar edge="top" title={nameOf("changes")} />
        <div className="desk-scroll">
          <ui.Inset space={3} inline={4}>
            <ChangeList {...part} />
          </ui.Inset>
        </div>
      </section>
      <section className="desk-pane" hidden={!!shown && shown !== "comments"}>
        <ui.Bar edge="top" title={nameOf("comments")} />
        <div className="desk-scroll">
          <ui.Inset space={3} inline={4}>
            <CommentList {...part} />
          </ui.Inset>
        </div>
      </section>
    </>
  );
}

function Desk(props: WorkspaceProps) {
  const controller = useWorkspaceController(props);
  const { form, pane, titles, hasChat, route, show, switchPane, calls } = controller;
  const { text } = useLabel();
  const tasks = msg(workspaceCopy, "tasks");
  const phone = form === "phone";
  const place = usePlace(controller.report);
  const [list, open] = useState<List>();
  const shown = phone ? (list ?? pane) : undefined;
  const away = (own: Place) => !!shown && shown !== own;
  return (
    <>
      <div className="desk" data-form={form}>
        {hasChat && (
          <section className="desk-pane" hidden={away("chat")}>
            <ui.Bar edge="top" title={titles.chat}>
              <TaskLine controller={controller} />
            </ui.Bar>
            <Conversation controller={controller} />
          </section>
        )}
        <main className="desk-pane" hidden={away("report")}>
          <ui.Bar
            edge="top"
            title={titles.report}
            leading={
              <span className="desk-marked">
                <ui.Button
                  label={
                    calls
                      ? { data: [tasks, stateWord("needs_input")].map(text).join(" · ") }
                      : tasks
                  }
                  variant="quiet"
                  icon="menu"
                  iconOnly
                  onPress={() => show({ kind: "tasks" })}
                />
                {calls && (
                  // The name of the button says it already.
                  <span className="desk-mark" aria-hidden>
                    <ui.Badge />
                  </span>
                )}
              </span>
            }
            trailing={
              <ui.Button
                label={msg(workspaceCopy, "setup")}
                icon="settings"
                variant="quiet"
                iconOnly
                onPress={() => show({ kind: "options" })}
              />
            }
          >
            {place && <ReportStatus {...place} />}
          </ui.Bar>
          <Report controller={controller} landmark="region" header={false}>
            {(version) => (
              <ui.Inset space={3} inline={4} readable>
                <ReportText {...version} cards={phone && !list} />
                <ReportLayers {...version} shows={LAYERS} />
              </ui.Inset>
            )}
          </Report>
        </main>
        {place && (
          <div className="desk-lists" hidden={away("changes") && away("comments")}>
            <Lists place={place} shown={shown} />
          </div>
        )}
      </div>
      {phone && (
        <div className="desk-places">
          <ui.Segmented
            size="sm"
            label={msg(exampleCopy, "view")}
            value={shown ?? pane}
            options={PLACES.filter((name) => name !== "chat" || hasChat).map((value) => ({
              value,
              label: nameOf(value),
            }))}
            onChange={(value) => {
              const next = PLACES.find((name) => name === value);
              if (next === "changes" || next === "comments") open(next);
              else if (next) {
                open(undefined);
                switchPane(next);
              }
            }}
          />
        </div>
      )}
      {place && <Follow report={place.report} route={route} onList={open} />}
      <Layers controller={controller} />
    </>
  );
}

export function App() {
  const { readonly, hideSource } = useAccess();
  const provider = shell.useProviderProps();
  return (
    <Surface {...provider} theme="ledger" namespaces={namespaces} packs={packs}>
      <ui.Stack fill gap={0}>
        <Desk readOnly={readonly} hideSource={hideSource} />
      </ui.Stack>
    </Surface>
  );
}
export { dispose };
