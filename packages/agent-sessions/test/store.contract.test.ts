import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { memorySessionStore } from "../src/testing/session-store.ts";
import { describeSessionStoreConformance } from "../src/testing.ts";

describeSessionStoreConformance(memorySessionStore, vitestApi);
