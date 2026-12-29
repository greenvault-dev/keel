import { workspaceRoutes } from "@keel-kit/workspace/web";
import { custom } from "./place.ts";

const options = { appId: "reports", page: "workspace", path: "/" } as const;
const standard = workspaceRoutes(options);
export const routes = custom
  ? workspaceRoutes({
      ...options,
      codec: {
        parse: (url) => standard.codec.parse(url),
        format: (route) =>
          standard.codec.format({ ...route, search: { ...route.search, surface: "custom" } }),
      },
    })
  : standard;
