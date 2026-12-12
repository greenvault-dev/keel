import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describeCatalogConformance } from "../src/testing.ts";
import { filesCopy, filesEs, statusCopy, statusEs } from "./support/namespaces.ts";

describeCatalogConformance(() => ({ namespaces: [filesCopy, statusCopy] }), vitestApi, {
  label: "built-in translations",
});

describeCatalogConformance(
  () => ({ namespaces: [filesCopy, statusCopy], packs: [filesEs, statusEs] }),
  vitestApi,
  { label: "with packs" },
);
