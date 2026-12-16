import { describeBackendConformance } from "@keel-kit/agent-conformance";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { memoryConversationStore } from "../src/testing/conversation-store.ts";
import { conformance, describeConversationStoreConformance } from "../src/testing.ts";

describeBackendConformance(() => conformance, vitestApi);
describeConversationStoreConformance(memoryConversationStore, vitestApi);
