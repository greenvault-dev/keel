import { createRoot } from "react-dom/client";
// oxlint-disable-next-line import/no-unassigned-import -- renderer styles
import "@keel-kit/ui-web/styles.css";
// oxlint-disable-next-line import/no-unassigned-import -- host placement only
import "./layout.css";

const surface = new URLSearchParams(location.search).get("surface");
const { App, dispose } =
  surface === "library"
    ? await import("./library-app.tsx")
    : surface === "editor" || surface === "preview" || surface === "comparison"
      ? await import("./report-app.tsx")
      : await import("./workspace-app.tsx");
const container = document.getElementById("root");
if (!container) throw Error("Missing root");
const app = createRoot(container);
app.render(<App />);
if (import.meta.hot)
  import.meta.hot.dispose(() => {
    app.unmount();
    dispose();
  });
