import { workspaceRoutes } from "@keel-kit/workspace/web";

export const focused = new URLSearchParams(location.search).get("surface") === "custom";
const options = { appId: "reports", page: "workspace", path: "/" } as const;
const standard = workspaceRoutes(options);
export const routes = focused
  ? workspaceRoutes({
      ...options,
      codec: {
        parse: (url) => standard.codec.parse(url),
        format: (route) =>
          standard.codec.format({ ...route, search: { ...route.search, surface: "custom" } }),
      },
    })
  : standard;
