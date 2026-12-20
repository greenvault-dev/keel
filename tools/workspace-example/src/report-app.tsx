import { msg } from "@keel-kit/copy";
import { widthFormSource } from "@keel-kit/device/web";
import type { DocumentState } from "@keel-kit/documents";
import { reportCopy, sections } from "@keel-kit/report-ui";
import { ReportPreview } from "@keel-kit/ui-web/preview";
import { useEffect, useState, useSyncExternalStore } from "react";
import { bindReports, Surface, ui } from "./bindings.tsx";
import { createReportClient } from "./report-client.ts";

const client = createReportClient();
const { PersistedReport, Comparison } = bindReports();
const form = widthFormSource();
const surface = new URLSearchParams(location.search).get("surface");
const subscribeSettings = (cb: () => void) => client.controls.subscribe(cb);
const subscribeForm = (cb: () => void) => form.subscribe(cb);
function Report() {
  const [id, set] = useState<string | null>();
  const [state, load] = useState<DocumentState | null>();
  const [failed, fail] = useState(false);
  const { readonly } = useSyncExternalStore(subscribeSettings, client.controls.get);
  useEffect(() => {
    let active = true;
    void client.tasks.list().then(async (result) => {
      if (!active) return;
      const documentId = result.ok ? result.value.documents[0]?.id : null;
      set(documentId ?? null);
      if (!documentId || surface === "editor") return;
      const doc = await client.documents.load(documentId);
      if (active) load(doc.ok ? doc.value : null);
    });
    return () => {
      active = false;
    };
  }, []);
  if (id === undefined || (id && surface !== "editor" && state === undefined))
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
  const current = useSyncExternalStore(subscribeForm, () => form.get());
  return (
    <Surface form={current}>
      <Report />
    </Surface>
  );
}
export const dispose = () => client.dispose();
