/** The menus of the workspace, by the names an app's menu policy sees. */
export const WORKSPACE_SURFACES = ["task", "document", "output"] as const;
export type WorkspaceSurface = (typeof WORKSPACE_SURFACES)[number];
