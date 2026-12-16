// oxlint-disable-next-line import/no-unassigned-import -- renderer styles
import "@keel-kit/ui-web/styles.css";
// oxlint-disable-next-line import/no-unassigned-import -- guide layout
import "./style.css";
import { createRoot } from "react-dom/client";
import { Preview } from "./preview.tsx";

const root = document.getElementById("root");
if (root) {
  const app = createRoot(root);
  if (location.search === "?preview" && window.parent !== window) app.render(<Preview />);
  else void import("./guide.tsx").then(({ Guide }) => app.render(<Guide />));
}
