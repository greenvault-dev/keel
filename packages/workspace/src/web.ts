import { createHistoryNavigator, type HistoryNavigator } from "@keel-kit/app-shell/web";
import { defaultRoutes, type WorkspaceRoutes } from "./routes.ts";

export { workspaceRoutes } from "./routes.ts";

export function workspaceHistory(routes: WorkspaceRoutes = defaultRoutes): HistoryNavigator {
  return createHistoryNavigator({ codec: routes.codec, mode: routes.history, home: routes.home });
}

export { canRestoreFocus } from "@keel-kit/app-shell/web";
