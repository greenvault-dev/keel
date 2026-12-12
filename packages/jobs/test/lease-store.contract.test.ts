import { fakeClock } from "@keel-kit/base/testing/clock";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { memoryLeaseStore } from "../src/testing/lease-store.ts";
import { describeLeaseStoreConformance } from "../src/testing.ts";

describeLeaseStoreConformance(
  () => {
    const clock = fakeClock({ now: 1_700_000_000_000 });
    const store = memoryLeaseStore({ clock });
    return {
      store,
      enqueue: (payload, tenant) => store.enqueue(payload, tenant),
      requestStop: (id) => store.requestStop(id),
      now: () => clock.now(),
      pass: (ms) => clock.advance(ms),
    };
  },
  vitestApi,
  { label: "memoryLeaseStore" },
);
