import {
  type Contract,
  defineContract,
  type RunOptions,
  runContract,
  type TestApi,
} from "@keel-kit/contract-kit";
import type { ProposalRecord, ProposalStore } from "./index.ts";

const row: ProposalRecord = {
  id: "a",
  kind: "write",
  key: "k",
  mode: "in_turn",
  requestKey: "r",
  payload: null,
  summary: null,
  hash: "h",
  status: "open",
  version: 1,
  createdAt: 2,
  updatedAt: 2,
};
export const proposalStoreContract: Contract<ProposalStore> = defineContract<ProposalStore>(
  "proposal-store",
  [
    {
      name: "lookup is scoped and listing oldest first",
      async run(s, c) {
        await s.create({ ...row });
        await s.create({ ...row, id: "b", requestKey: "s", createdAt: 1 });
        c.equal(await s.byRequestKey("k", "r"), row);
        c.equal(await s.byRequestKey("other", "r"), undefined);
        c.equal(
          (await s.list({ key: "k" })).map((r) => r.id),
          ["b", "a"],
        );
      },
    },
    {
      name: "one approval wins, interrupted claims remain recoverable",
      async run(s, c) {
        await s.create({ ...row });
        const claim = () => s.replace({ ...row, status: "applying", version: 2 }, 1);
        const winners = await Promise.all([claim(), claim()]);
        c.equal(winners.filter((w) => w.ok).length, 1);
        c.equal(winners.find((w) => !w.ok)?.error.kind, "conflict");
        c.equal(
          (await s.list({ status: ["applying"] })).map((r) => r.id),
          ["a"],
        );
        c.equal(await s.list({ status: ["open"] }), []);
      },
    },
  ],
);
export function describeProposalStoreConformance(
  make: () => ProposalStore | Promise<ProposalStore>,
  api: TestApi,
  o?: RunOptions,
): void {
  runContract(proposalStoreContract, make, api, o);
}
