import type { Route } from "@keel-kit/app-shell";
import { msg } from "@keel-kit/copy";
import { useState, useSyncExternalStore } from "react";
import { exampleCopy } from "./copy.ts";
import type { createReportClient } from "./report-client.ts";
import { routes } from "./routes.ts";
import { useView } from "./settings.ts";
import { ui, useForm } from "./surface.tsx";

interface StartPresentationProps {
  client: ReturnType<typeof createReportClient>;
  go: (route: Route) => void;
}

export function StartPresentation({ client, go }: StartPresentationProps) {
  const { readonly } = useSyncExternalStore(client.controls.subscribe, client.controls.get);
  const { locale } = useView();
  const desktop = useForm() === "desktop";
  const [open, show] = useState(false);
  const [topic, set] = useState("");
  const [status, tell] = useState<"ready" | "busy" | "failed">("ready");
  const busy = status === "busy";
  async function create() {
    if (!topic.trim() || busy || readonly) return;
    tell("busy");
    try {
      const task = await client.createStandalone(topic.trim(), locale);
      show(false);
      tell("ready");
      set("");
      go(routes.target({ taskId: task.id, documentId: task.id, revisionId: null }, "report"));
    } catch {
      tell("failed");
    }
  }
  const title = msg(exampleCopy, "startPresentation");
  if (readonly) return null;
  return (
    <>
      <ui.Button variant="quiet" label={title} onPress={() => show(true)} />
      {open && (
        <ui.Sheet
          open
          kind="modal"
          initialFocus={desktop ? "first" : "content"}
          dismissible={!busy}
          title={title}
          onDismiss={() => {
            if (!busy) show(false);
          }}
        >
          <ui.Stack gap={3}>
            <ui.Field
              label={msg(exampleCopy, "topic")}
              maxLength={client.nameLimit}
              focusOnMount={desktop}
              help={msg(exampleCopy, "draftDeck")}
              value={topic}
              onInput={set}
              onChange={set}
              onSubmit={() => void create()}
              disabled={busy}
            />
            {status === "failed" && <ui.LiveRegion text={msg(exampleCopy, "error")} />}
            <ui.Button
              variant="primary"
              label={msg(exampleCopy, "createPresentation")}
              disabled={!topic.trim() || busy}
              busy={busy}
              onPress={() => void create()}
            />
          </ui.Stack>
        </ui.Sheet>
      )}
    </>
  );
}
