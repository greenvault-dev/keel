import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { checkOrigin, clientAddress, rateKey } from "../src/index.ts";
import { describeClientAddressConformance, describeOriginConformance } from "../src/testing.ts";

describeClientAddressConformance(() => ({ clientAddress, rateKey }), vitestApi, {
  label: "clientAddress",
});
describeOriginConformance(() => checkOrigin, vitestApi, { label: "checkOrigin" });
