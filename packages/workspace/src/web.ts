import { type RouteCodec, routeCodec } from "@keel-kit/app-shell";
import { createHistoryNavigator, type HistoryNavigator } from "@keel-kit/app-shell/web";
import { workspaceApp } from "./routes.ts";

export function workspaceHistory(codec?: RouteCodec): HistoryNavigator {
  const app = workspaceApp("workspace");
  return createHistoryNavigator({
    codec: codec ?? routeCodec(app),
    mode: app.history,
    home: app.home,
  });
}

/** Don't bring up a touch keyboard or move focus away from a newer input. */
export function canRestoreFocus(win: Window): boolean {
  const { activeElement, body } = win.document;
  return (
    !win.matchMedia("(pointer: coarse)").matches &&
    (activeElement === body || activeElement?.tagName === "BUTTON")
  );
}
