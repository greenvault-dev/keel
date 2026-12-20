import { createHistoryNavigator, type HistoryNavigator } from "@keel-kit/app-shell/web";
import { defaultRoutes, type WorkspaceRoutes } from "./routes.ts";

export { workspaceRoutes } from "./routes.ts";

export function workspaceHistory(routes: WorkspaceRoutes = defaultRoutes): HistoryNavigator {
  return createHistoryNavigator({ codec: routes.codec, mode: routes.history, home: routes.home });
}

/** Don't bring up a touch keyboard or move focus away from a newer input. */
export function canRestoreFocus(win: Window): boolean {
  const { activeElement, body } = win.document;
  return (
    !win.matchMedia("(pointer: coarse)").matches &&
    (activeElement === body || activeElement?.tagName === "BUTTON")
  );
}
