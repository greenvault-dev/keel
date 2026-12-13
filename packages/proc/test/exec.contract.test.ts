import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { boundedExec } from "../src/index.ts";
import { fakeExec } from "../src/testing/exec.ts";
import { describeExecConformance, EXEC_CONTRACT_FIXTURES } from "../src/testing.ts";
import { clock, env } from "./support.ts";

describeExecConformance(() => ({ exec: boundedExec({ clock, env }) }), vitestApi, {
  label: "boundedExec",
});
describeExecConformance(() => ({ exec: fakeExec(EXEC_CONTRACT_FIXTURES) }), vitestApi, {
  label: "fakeExec",
});
