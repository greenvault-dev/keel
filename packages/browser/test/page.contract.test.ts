import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { FakePage } from "../src/testing/page.ts";
import { describePageConformance } from "../src/testing.ts";

describePageConformance(() => new FakePage(), vitestApi, { label: "fixture" });
