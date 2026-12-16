import {
  type Contract,
  defineContract,
  type RunOptions,
  runContract,
  type TestApi,
} from "@keel-kit/contract-kit";
import type { PairingChannel, PairingStores } from "./index.ts";
export const pairingStoresContract: Contract<PairingStores> = defineContract<PairingStores>(
  "pairing-stores",
  [
    {
      name: "attempts and settlement have one order under contention",
      async run({ requests: r }, ctx) {
        await r.create({
          requestId: "r",
          deviceId: "d",
          codeHash: "a".repeat(64),
          label: "device",
          expiresAt: 20,
        });
        ctx.equal(
          (await Promise.all([r.spendAttempt("r"), r.spendAttempt("r")])).toSorted((a, b) => a - b),
          [1, 2],
        );
        ctx.equal(await r.stale(20), ["r"]);
        ctx.equal(
          (await Promise.all([r.settle("r", "expired", 20), r.settle("r", "declined", 20)])).filter(
            Boolean,
          ).length,
          1,
        );
        ctx.equal(await r.stale(30), []);
      },
    },
    {
      name: "a competing account cannot take over a device",
      async run({ devices: d }, ctx) {
        const claim = (accountId: string) =>
          d.upsert({
            deviceId: "d",
            accountId,
            name: "device",
            source: "paired",
            sessionId: accountId,
          });
        ctx.equal((await Promise.all([claim("a"), claim("b")])).filter(Boolean).length, 1);
      },
    },
  ],
);
export const pairingChannelContract: Contract<PairingChannel> = defineContract<PairingChannel>(
  "pairing-channel",
  [
    {
      name: "closes",
      run(c, ctx) {
        ctx.equal(c.isOpen(), true);
        c.close("declined");
        ctx.equal(c.isOpen(), false);
      },
    },
  ],
);
export function describePairingStoresConformance(
  make: () => PairingStores | Promise<PairingStores>,
  api: TestApi,
  o?: RunOptions,
): void {
  runContract(pairingStoresContract, make, api, o);
}
export function describePairingChannelConformance(
  make: () => PairingChannel | Promise<PairingChannel>,
  api: TestApi,
  o?: RunOptions,
): void {
  runContract(pairingChannelContract, make, api, o);
}
