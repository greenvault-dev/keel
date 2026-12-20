import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { memoryDocumentStore } from "../src/testing/document-store.ts";
import { memoryOriginResolver } from "../src/testing/origin-resolver.ts";
import { memoryResumeStore } from "../src/testing/resume-store.ts";
import { memoryTaskIndex } from "../src/testing/task-index.ts";
import {
  describeDocumentStoreConformance,
  describeOriginResolverConformance,
  describeResumeStoreConformance,
  describeTaskIndexConformance,
} from "../src/testing.ts";

describeDocumentStoreConformance(memoryDocumentStore, vitestApi);
describeResumeStoreConformance(memoryResumeStore, vitestApi);
describeTaskIndexConformance(memoryTaskIndex, vitestApi);
describeOriginResolverConformance(memoryOriginResolver, vitestApi);
