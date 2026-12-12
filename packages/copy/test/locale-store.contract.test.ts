import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { memoryLocaleStore } from "../src/testing/locale-store.ts";
import { describeLocaleStoreConformance } from "../src/testing.ts";

describeLocaleStoreConformance(() => memoryLocaleStore(), vitestApi, {
  label: "memoryLocaleStore",
});
