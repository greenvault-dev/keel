import { describeBackendConformance } from "@keel-kit/agent-conformance";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { conformance } from "../src/testing.ts";

describeBackendConformance(() => conformance, vitestApi);
