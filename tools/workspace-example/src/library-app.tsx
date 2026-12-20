import { msg } from "@keel-kit/copy";
import { createLibrary, useLibrary, workspaceCopy } from "@keel-kit/workspace/library";
import { createReportClient } from "./report-client.ts";
import { type registry, Surface, ui, useStandaloneForm } from "./surface.tsx";

const Library = createLibrary<typeof registry>(ui, "thread");
const client = createReportClient();

export function App() {
  const form = useStandaloneForm();
  const { library } = useLibrary(client.tasks);
  return (
    <Surface form={form} namespaces={[workspaceCopy]}>
      {library ? (
        <ui.Inset space={3}>
          <Library
            library={library}
            openTask={(task) =>
              void import("./routes.ts").then(({ routes }) =>
                location.assign(routes.codec.format(routes.task(task.id))),
              )
            }
            openDocument={(documentId, revisionId) =>
              void import("./routes.ts").then(({ routes }) =>
                location.assign(
                  routes.codec.format(
                    routes.target({ taskId: null, documentId, revisionId }, "report"),
                  ),
                ),
              )
            }
          />
        </ui.Inset>
      ) : (
        <ui.Text text={msg(workspaceCopy, library === null ? "unavailable" : "loading")} />
      )}
    </Surface>
  );
}

export const dispose = () => client.dispose();
