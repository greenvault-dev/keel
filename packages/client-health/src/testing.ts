import { type Contract, defineContract, runContract, type TestApi } from "@keel-kit/contract-kit";
import type { ReportStore } from "./server.ts";
import { fakeHealthEnv } from "./testing/env.ts";
export const STACK_FIXTURES = [
  { input: "    at secret (private.js:1:2)", output: [] },
  {
    input: "Error: private\n    at render (/path/page_chunk.js?key=value:12:8)",
    output: ["render@page_chunk.js:12"],
  },
  { input: "paint@/path/view_chunk.js:5:4", output: ["paint@view_chunk.js:5"] },
] as const;
export const reportStoreContract: Contract<ReportStore> = defineContract<ReportStore>(
  "report-store",
  [
    {
      name: "counts a repeated signature within account and returns the latest report",
      async run(s, c) {
        const r = {
          at: 1,
          kind: "user",
          code: "problem",
          build: null,
          device: fakeHealthEnv().device(),
          breadcrumbs: [],
          detail: {},
        } as const;
        await s.record({ ...r, breadcrumbs: [] }, 1, "a");
        await s.record({ ...r, breadcrumbs: [], at: 2 }, 2, "a");
        await s.record({ ...r, breadcrumbs: [] }, 3, "b");
        c.equal(
          (await s.list({ limit: 5 })).map((x) => [x.account, x.count, x.receivedAt]),
          [
            ["b", 1, 3],
            ["a", 2, 2],
          ],
        );
        c.equal((await s.list({ limit: 1, since: 4 })).length, 0);
      },
    },
  ],
);
export function describeReportStoreConformance(make: () => ReportStore, api: TestApi): void {
  runContract(reportStoreContract, make, api);
}
