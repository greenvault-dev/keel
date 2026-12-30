import { msg } from "@keel-kit/copy";
import type { DocumentState } from "@keel-kit/documents";
import { reportCopy, sections } from "@keel-kit/report-ui";
import { workbookCopy } from "@keel-kit/report-ui/workbook";
import { ReportPreview } from "@keel-kit/ui-web/preview";
import { useLibrary } from "@keel-kit/workspace/library";
import { useEffect, useState, useSyncExternalStore } from "react";
import { bindReports } from "./bindings.tsx";
import { surface } from "./place.ts";
import { createReportClient } from "./report-client.ts";
import { Surface, ui, useForm } from "./surface.tsx";

const client = createReportClient();
const { PersistedReport, Comparison } = bindReports();
const subscribe = (cb: () => void) => client.controls.subscribe(cb);
function Report() {
  const { library } = useLibrary(client.tasks);
  const id = library?.documents[0]?.id;
  const [state, load] = useState<DocumentState | null>();
  const [failed, fail] = useState(false);
  const { readonly } = useSyncExternalStore(subscribe, client.controls.get);
  useEffect(() => {
    if (!id || surface === "editor") return undefined;
    let active = true;
    void client.documents.load(id).then((doc) => {
      if (active) load(doc.ok ? doc.value : null);
    });
    return () => {
      active = false;
    };
  }, [id]);
  if (library === undefined || (id && surface !== "editor" && state === undefined))
    return <ui.Text text={msg(reportCopy, "loading")} />;
  if (surface === "editor" && id)
    return <PersistedReport host={client} documentId={id} readOnly={readonly} />;
  if (!state || failed) return <ui.Text text={msg(reportCopy, "unavailable")} />;
  const latest = state.revisions.at(-1);
  return (
    <ui.Inset space={3}>
      {surface === "preview" ? (
        <ui.Stack>
          <ui.Text text={msg(reportCopy, "draft")} />
          <ReportPreview
            title={{ data: state.title }}
            sections={sections(state.draft, "")}
            onError={() => fail(true)}
          />
        </ui.Stack>
      ) : surface === "comparison" && latest ? (
        <Comparison before={latest.report} after={state.draft} />
      ) : (
        <ui.Text text={msg(reportCopy, "unavailable")} />
      )}
    </ui.Inset>
  );
}

export function App() {
  const current = useForm();
  return (
    <Surface form={current} namespaces={[reportCopy, workbookCopy]}>
      <Report />
    </Surface>
  );
}
export const dispose = () => client.dispose();
