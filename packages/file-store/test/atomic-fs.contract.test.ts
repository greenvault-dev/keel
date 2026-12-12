import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { afterAll } from "vitest";
import { describeAtomicFsConformance } from "../src/testing.ts";
import { nodeSubject, removeScratch } from "./support/disk.ts";

afterAll(removeScratch);

describeAtomicFsConformance(nodeSubject, vitestApi, { label: "nodeAtomicFs" });
