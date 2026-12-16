import { type Contract, defineContract, runContract, type TestApi } from "@keel-kit/contract-kit";
import { ok } from "@keel-kit/result";
import type { ClaimTransport } from "./index.ts";
export const CLAIM_TRACES = [
  "origin",
  "reload",
  "order",
  "outward",
  "wrong_tab",
  "timeout",
  "interrupt",
] as const;
export const claimTransportContract: Contract<ClaimTransport> = defineContract<ClaimTransport>(
  "claim-transport",
  [
    {
      name: "request belongs to the originating tab through reload and closes once",
      async run(t, c) {
        c.equal((await t.claim("request", "other")).ok, false);
        c.equal((await t.claim("request", "origin")).ok, true);
        c.equal((await t.claim("request", "origin")).ok, true);
        c.equal((await t.answer("request", "other", ok(null))).ok, false);
        c.equal((await t.answer("request", "origin", ok(null))).ok, true);
        c.equal((await t.claim("request", "origin")).ok, false);
      },
    },
  ],
);
export function describeClaimTransportConformance(make: () => ClaimTransport, api: TestApi): void {
  runContract(claimTransportContract, make, api);
}
